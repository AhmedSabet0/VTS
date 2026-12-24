"""SD-WAN overlay from the vManage API: BFD tunnels with loss / latency / jitter, control
connections and alarms. Changes become events for the correlation engine."""

import asyncio
import http.cookiejar
import json
import logging
import random
import ssl
import time
import urllib.parse
import urllib.request

from . import config, topo
from .logs import add_event
from .state import STATE, now

log = logging.getLogger("nettwin.sdwan")


def _colors(dev):
    d = topo.TOPO.devices[dev]
    roles = " ".join(str(p.get("role") or "") for p in d["ports"] if p.get("st") == "Active").lower()
    out = [c for c in ("mpls", "private1") if c in roles]
    if d["site"].startswith("DC-") or d["site"].startswith("CC-") or not out:
        out = ["mpls", "private1"]
    return out


def _edges():
    T = topo.TOPO
    return [n for n, d in T.devices.items() if d["kind"] == "router" and STATE.cfg.get(n, {}).get("ip")]


def tunnel_key(a, ca, b, cb):
    return "|".join((a, ca, b, cb)) if a < b else "|".join((b, cb, a, ca))


def _update(key, a, ca, b, cb, state, loss=None, latency=None, jitter=None, source="sdwan"):
    T = topo.TOPO
    old = STATE.tunnels.get(key)
    rec = {"a": a, "b": b, "color_a": ca, "color_b": cb, "a_site": T.devices[a]["site"] if a in T.devices else None,
           "b_site": T.devices[b]["site"] if b in T.devices else None, "state": state,
           "loss": loss, "latency": latency, "jitter": jitter, "updated": now().isoformat()}
    if old and old["state"] != state:
        et = "bfd_down" if state == "down" else "bfd_up"
        add_event(a, et, f"BFD session {state}: {a} ({ca}) <-> {b} ({cb})", severity=3 if state == "down" else 5,
                  code="BFD-STATE-CHANGE", source=source)
    STATE.tunnels[key] = rec


# --------------------------------------------------------------------------- demo
class DemoSdwan:
    bad = {}  # (device, color) -> (loss %, latency ms)

    @classmethod
    def tick(cls):
        edges = _edges()
        hubs = [e for e in edges if topo.TOPO.devices[e]["site"].startswith("DC-")]
        dead = {n for n in edges if STATE.devices.get(n, {}).get("status") in ("down", "unreachable")}
        seen = set()
        for a in edges:
            for b in hubs:
                if a == b:
                    continue
                for c in set(_colors(a)) & set(_colors(b)):
                    k = tunnel_key(a, c, b, c)
                    if k in seen:
                        continue
                    seen.add(k)
                    up = a not in dead and b not in dead
                    loss = random.uniform(0, 0.3)
                    lat = random.uniform(4, 22) + (6 if c == "private1" else 0)
                    for end in ((a, c), (b, c)):
                        if end in cls.bad:
                            loss += cls.bad[end][0] * random.uniform(0.8, 1.2)
                            lat += cls.bad[end][1] * random.uniform(0.8, 1.2)
                    _update(k, *(k.split("|")), "up" if up else "down",
                            round(loss, 2) if up else None, round(lat, 1) if up else None,
                            round(random.uniform(0.3, 3), 1) if up else None)
        for k in [k for k in STATE.tunnels if k not in seen]:
            STATE.tunnels.pop(k)
        STATE.sdwan.update(ok=True, error=None, demo=True, polled=now().isoformat())


# --------------------------------------------------------------------------- vManage
class VManageAPI:
    def __init__(self, url, user, password):
        self.base = url.rstrip("/")
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
                                              urllib.request.HTTPSHandler(context=ctx))
        self.user, self.password, self.token = user, password, None

    def _req(self, method, path, data=None, headers=None):
        h = {"Content-Type": "application/json"}
        h.update(headers or {})
        if self.token:
            h["X-XSRF-TOKEN"] = self.token
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        with self.op.open(r, timeout=30) as resp:
            return resp.read().decode()

    def login(self):
        body = urllib.parse.urlencode({"j_username": self.user, "j_password": self.password}).encode()
        txt = self._req("POST", "/j_security_check", body, {"Content-Type": "application/x-www-form-urlencoded"})
        if "<html" in txt.lower():
            raise RuntimeError("vManage login failed")
        try:
            self.token = self._req("GET", "/dataservice/client/token").strip()
        except Exception:
            self.token = None

    def get(self, path):
        txt = self._req("GET", "/dataservice" + path)
        return json.loads(txt).get("data", []) if txt.strip() else []

    def post(self, path, body):
        txt = self._req("POST", "/dataservice" + path, json.dumps(body).encode())
        return json.loads(txt).get("data", []) if txt.strip() else []


def _num(rec, *words):
    for k, v in rec.items():
        lk = k.lower()
        if all(w in lk for w in words):
            try:
                return float(v)
            except (TypeError, ValueError):
                continue
    return None


_api = {"obj": None}
_alarms_seen = set()


def poll_vmanage(cfg):
    T = topo.TOPO
    api = _api["obj"]
    if api is None or api.base != cfg["url"].rstrip("/"):
        api = VManageAPI(cfg["url"], cfg["user"], cfg["password"])
        api.login()
        _api["obj"] = api
    try:
        devices = api.get("/device")
    except Exception:
        api.login()
        devices = api.get("/device")
    by_name = {n.upper(): n for n in T.devices}
    sys2dev = {}
    for d in devices:
        hn = str(d.get("host-name", "")).upper()
        if hn in by_name:
            sys2dev[d.get("system-ip")] = by_name[hn]
    STATE.sdwan["devices"] = {d.get("host-name"): {"system_ip": d.get("system-ip"), "reachability": d.get("reachability"),
                                                   "personality": d.get("personality"), "site_id": d.get("site-id")}
                              for d in devices}
    seen = set()
    loss_th = float(cfg.get("loss_pct", 2))
    for d in devices:
        if d.get("personality") != "vedge" or d.get("reachability") != "reachable":
            continue
        sysip = d.get("system-ip")
        me = sys2dev.get(sysip)
        if not me:
            continue
        stats = {}
        try:
            for r in api.get(f"/device/app-route/statistics?deviceId={sysip}"):
                k = (r.get("remote-system-ip"), r.get("local-color"), r.get("remote-color"))
                stats[k] = (_num(r, "loss") or 0.0, _num(r, "latency"), _num(r, "jitter"))
        except Exception:
            pass
        for r in api.get(f"/device/bfd/sessions?deviceId={sysip}"):
            peer = sys2dev.get(r.get("system-ip"))
            if not peer:
                continue
            ca, cb = r.get("local-color") or "default", r.get("color") or "default"
            k = tunnel_key(me, ca, peer, cb)
            if k in seen:
                continue
            seen.add(k)
            loss, lat, jit = stats.get((r.get("system-ip"), ca, cb), (None, None, None))
            _update(k, *k.split("|"), "up" if r.get("state") == "up" else "down", loss, lat, jit)
        try:
            for r in api.get(f"/device/control/connections?deviceId={sysip}"):
                if r.get("state") != "up":
                    add_event(me, "control_down", f"Control connection to {r.get('peer-type')} {r.get('system-ip')} "
                              f"over {r.get('local-color')} is {r.get('state')}", severity=3, code="CONTROL-CONN")
        except Exception:
            pass
    try:
        alarms = api.post("/alarms", {"query": {"condition": "AND", "rules": [
            {"value": ["1"], "field": "entry_time", "type": "date", "operator": "last_n_hours"}]}})
        for a in alarms[:200]:
            uid = a.get("uuid") or a.get("id") or json.dumps(a, sort_keys=True)[:200]
            if uid in _alarms_seen:
                continue
            _alarms_seen.add(uid)
            devs = a.get("devices") or [{}]
            sysip = (devs[0] or {}).get("system-ip")
            dev = sys2dev.get(sysip)
            if dev:
                from .logs import classify
                msg = a.get("message") or a.get("eventname") or a.get("rule_name_display") or "alarm"
                add_event(dev, classify(a.get("eventname"), str(msg)), f"vManage alarm: {msg}",
                          severity={"Critical": 2, "Major": 3, "Medium": 4, "Minor": 5}.get(a.get("severity"), 5),
                          code=str(a.get("eventname") or "ALARM"))
    except Exception:
        pass
    for k in [k for k in STATE.tunnels if k not in seen]:
        STATE.tunnels.pop(k)
    STATE.sdwan.update(ok=True, error=None, demo=False, polled=now().isoformat(), loss_th=loss_th)


async def sdwan_loop():
    await asyncio.sleep(8)
    while True:
        cfg = STATE.settings.get("sdwan", {})
        wait = max(30, int(cfg.get("interval", 120)))
        try:
            if config.DEMO_MODE:
                DemoSdwan.tick()
                wait = 30
            elif cfg.get("enabled") and cfg.get("url"):
                await asyncio.to_thread(poll_vmanage, cfg)
        except Exception as e:
            STATE.sdwan.update(ok=False, error=str(e)[:300])
            _api["obj"] = None
            log.warning("vManage poll: %s", e)
        await asyncio.sleep(wait)
