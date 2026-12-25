"""Zabbix: its risks on NetTwin's devices, read over the Zabbix API (JSON-RPC, 6.0 and later).

While nothing is wrong this module is silent. Every problem at or above the chosen severity is
tied to a device or a host of the topology, first by IP and then by name, and travels in
/api/state, so the map, the racks and every page can mark it the moment it is seen.

What is asked of Zabbix, and with which method:

  apiinfo.version     which dialect to speak (the token moved to a header in 6.4)
  host.get            the monitored hosts, their addresses and their agent/SNMP availability
  problem.get         the open problems from the chosen severity up
  trigger.get         which host a problem is on; drops disabled and dependent triggers
  item.get            ping results, and the latest values for the sheet of one device
  event.get           the recent history of one device
  event.acknowledge   the only call that writes, and only when an admin presses the button

The token is encrypted in the database and never leaves the server.
"""

import asyncio
import datetime as dt
import json
import logging
import random
import time
from urllib.parse import quote, urlsplit

import httpx

from . import config, crypto, topo
from .state import STATE, now

log = logging.getLogger("nettwin.zabbix")

# Zabbix numbers its severities; the names are the ones its own pages use
SEV = ["Not classified", "Information", "Warning", "Average", "High", "Disaster"]
MASK = "********"
HOSTS_EVERY = 300      # seconds between two reads of the host list
CHUNK = 400            # ids per request, so a long list stays a normal request
TRUST_AGE = 600        # a ping result older than this proves nothing
WAKE = asyncio.Event()  # set when the settings change: poll now, not at the next turn


class ZabbixError(RuntimeError):
    pass


def sev_level(name):
    return SEV.index(name) if name in SEV else 3


# --------------------------------------------------------------------------- API
def candidates(url):
    """The addresses to try for what somebody typed: the page's address or the API's."""
    url = str(url or "").strip()
    if url and "://" not in url:
        url = "http://" + url
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ZabbixError("The address has to start with http:// or https://")
    base = f"{parts.scheme}://{parts.netloc}{parts.path}".rstrip("/")
    if base.endswith("/api_jsonrpc.php"):
        return [base]
    if base.endswith(".php"):
        base = base.rsplit("/", 1)[0]
    out = [base + "/api_jsonrpc.php"]
    if not base.endswith("/zabbix"):
        out.append(base + "/zabbix/api_jsonrpc.php")
    return out


class Api:
    def __init__(self, url, token, verify=True, transport=None):
        self.urls = candidates(url)
        self.url = None
        self.token = token or ""
        self.version = None
        self.header = True
        self.n = 0
        self.http = httpx.AsyncClient(verify=bool(verify), timeout=20, follow_redirects=False, transport=transport)

    async def close(self):
        await self.http.aclose()

    @property
    def web(self):
        """The address of the Zabbix pages, for links."""
        return (self.url or self.urls[0]).rsplit("/", 1)[0]

    async def _post(self, url, body, headers):
        host = urlsplit(url).netloc
        try:
            r = await self.http.post(url, content=json.dumps(body), headers=headers)
        except httpx.TimeoutException:
            raise ZabbixError(f"{host} did not answer in time")
        except httpx.HTTPError as e:
            text = str(e) or type(e).__name__
            if "CERTIFICATE" in text.upper():
                raise ZabbixError(f"The certificate of {host} is not trusted here. Add its CA to this server, or switch off the certificate check.")
            here = urlsplit(url).hostname in ("localhost", "127.0.0.1", "::1")
            raise ZabbixError(f"Cannot reach {host}: {text[:160]}" + (". Inside Docker that is the container itself: use the server's own IP" if here else ""))
        if r.is_redirect:
            raise ZabbixError(f"The server sends us to {r.headers.get('location', '')[:200]}. Use that address.")
        return r

    async def _call(self, method, params, auth=True):
        self.n += 1
        body = {"jsonrpc": "2.0", "method": method, "params": params, "id": self.n}
        headers = {"Content-Type": "application/json-rpc"}
        if auth:
            if self.header:
                headers["Authorization"] = "Bearer " + self.token
            else:
                body["auth"] = self.token
        r = await self._post(self.url, body, headers)
        try:
            data = r.json()
        except ValueError:
            data = None
        if not isinstance(data, dict) or ("result" not in data and "error" not in data):
            raise ZabbixError(f"HTTP {r.status_code} from {self.url}, and the answer is not from the Zabbix API")
        if "error" in data:
            e = data["error"] or {}
            raise ZabbixError(str(e.get("data") or e.get("message") or "unknown error").strip().rstrip("."))
        return data["result"]

    async def connect(self):
        """Find the API and learn its version. This call takes no token, and refuses one."""
        last = None
        for url in self.urls:
            self.url = url
            try:
                v = await self._call("apiinfo.version", {}, auth=False)
            except ZabbixError as e:
                if last is None or "HTTP 404" in str(last):  # "not here" says less than any other answer
                    last = e
                continue
            self.version = str(v)
            self.urls = [url]  # found: do not look elsewhere when it fails later
            break
        else:
            self.url = None
            raise last
        nums = tuple(int(x) if x.isdigit() else 0 for x in self.version.split(".")[:2])
        if nums < (6, 0):
            raise ZabbixError(f"This is Zabbix {self.version}. NetTwin needs 6.0 or later.")
        self.header = nums >= (6, 4)
        self.nums = nums
        return self.version

    async def call(self, method, params):
        if self.version is None:
            await self.connect()
        try:
            return await self._call(method, params)
        except ZabbixError as e:
            # Apache drops the Authorization header unless it is told not to. Up to 7.0 the token
            # may also travel in the body, so try that once before giving up.
            if self.header and self.nums < (7, 2) and "authori" in str(e).lower():
                self.header = False
                try:
                    return await self._call(method, params)
                except ZabbixError:
                    self.header = True
            if "authori" in str(e).lower() or "re-login" in str(e).lower():
                hint = " On Apache, add: SetEnvIf Authorization \"(.*)\" HTTP_AUTHORIZATION=$1" if self.nums >= (7, 2) else ""
                raise ZabbixError(f"Zabbix refused the API token ({e}).{hint}")
            raise


# --------------------------------------------------------------------------- which object is it
def _plain(s):
    return str(s or "").strip().lower()


def index():
    """Every device and host of the topology, by address, by name and by key."""
    T = topo.TOPO
    by_ip, by_name, by_key = {}, {}, {}

    def put(kind, key, name, ip, site):
        o = {"kind": kind, "key": key, "name": name, "site": site}
        if ip:
            by_ip.setdefault(ip, []).append(o)
        by_name.setdefault(_plain(name), []).append(o)
        by_key[key] = o

    for n, d in T.devices.items():
        put("device", n, n, (STATE.cfg.get(n) or {}).get("ip") or d.get("ip"), d["site"])
    for h in T.hosts:
        put("host", h["key"], h["name"], h["ip"], h["site"])
    return by_ip, by_name, by_key


def match(zhosts, manual):
    """Zabbix host id -> the objects it stands for, and how that was decided.

    The members of a switch stack or a firewall cluster share one address, so one Zabbix host may
    stand for several. A name may not: "Service PC" exists at every site, and marking them all for
    one risk would be worse than marking none."""
    by_ip, by_name, by_key = index()
    out = {}
    for z in zhosts:
        objs, how = [], None
        want = manual.get(z.get("host"))
        if want == "-":  # told to leave this one alone
            out[z["hostid"]] = {"objs": [], "how": "ignored"}
            continue
        if want and want in by_key:
            objs, how = [by_key[want]], "chosen"
        if not objs:
            for i in z.get("interfaces") or []:
                if i.get("ip") and i["ip"] != "127.0.0.1" and by_ip.get(i["ip"]):
                    objs, how = by_ip[i["ip"]], "address"
                    break
        if not objs:
            for n in (z.get("host"), z.get("name"), str(z.get("host") or "").split(".")[0]):
                found = by_name.get(_plain(n)) or []
                if len(found) == 1:
                    objs, how = found, "name"
                    break
                if found:
                    how = "ambiguous"
        out[z["hostid"]] = {"objs": objs, "how": how}
    return out


# --------------------------------------------------------------------------- the live picture
class Live:
    """What the last polls brought. One per process."""

    def __init__(self):
        self.api = None
        self.key = None        # the settings the connection was made with
        self.hosts = {}        # host id -> Zabbix host
        self.match = {}
        self.hosts_at = 0.0
        self.pings = {}        # host id -> {"up", "rtt", "loss", "at"}
        self.newest = 0        # when Zabbix last stored a value, by its own clock
        self.fails = 0
        self.sig = None
        self.detail = {}       # object -> (time, answer)

    def reset(self):
        api, self.api = self.api, None
        self.key, self.hosts, self.match, self.hosts_at, self.pings, self.newest, self.detail = None, {}, {}, 0.0, {}, 0, {}
        return api


LIVE = Live()


def empty(**kw):
    out = {"on": False, "ok": None, "error": None, "version": None, "polled": None, "url": None, "demo": False,
           "problems": [], "objects": {}, "hosts": 0, "matched": 0}
    out.update(kw)
    return out


STATE.zabbix = empty()


def cfg_now():
    return STATE.settings.get("zabbix", {}) if STATE.settings else {}


def token_of(cfg):
    t = cfg.get("token") or ""
    return crypto.dec(t[4:]) or "" if t.startswith("enc:") else t


def seal(new, old):
    """The settings as they are stored: the token encrypted, and never sent on to a new address.

    A masked token means "keep the one you have". It is only kept while the address stays the
    same: otherwise anybody who can edit the address could have the token delivered to a server
    of theirs."""
    new = dict(new)
    tok = str(new.get("token") or "").strip()
    if tok == MASK:
        if old.get("token") and _host(new.get("url")) != _host(old.get("url")):
            raise ZabbixError("The address changed. Enter the API token again.")
        tok = old.get("token") or ""
    elif tok and not tok.startswith("enc:"):
        tok = "enc:" + crypto.enc(tok)
    new["token"] = tok
    if new.get("url"):
        candidates(new["url"])  # refuses anything that is not a web address
        new["url"] = str(new["url"]).strip()
    try:
        new["interval"] = min(3600, max(10, int(new.get("interval") or 30)))
    except (TypeError, ValueError):
        new["interval"] = 30
    if new.get("min_severity") not in SEV:
        new["min_severity"] = "Average"
    m = new.get("map")
    new["map"] = {str(k)[:200]: str(v)[:200] for k, v in m.items() if k and v} if isinstance(m, dict) else dict(old.get("map") or {})
    return new


def _host(url):
    try:
        p = urlsplit(candidates(url)[0])
        return p.scheme, p.netloc.lower()
    except ZabbixError:
        return None


def _chunks(ids):
    ids = list(ids)
    return [ids[i:i + CHUNK] for i in range(0, len(ids), CHUNK)]


async def read_hosts(api, groups=""):
    p = {"output": ["hostid", "host", "name", "maintenance_status"], "monitored_hosts": True,
         "selectInterfaces": ["ip", "dns", "type", "main", "available", "error"]}
    names = [g.strip() for g in str(groups or "").split(",") if g.strip()]
    if names:
        found = await api.call("hostgroup.get", {"output": ["groupid", "name"], "filter": {"name": names}})
        missing = [n for n in names if n not in {g["name"] for g in found}]
        if missing:
            raise ZabbixError(f"No host group named {', '.join(missing)}, or the token may not see it")
        p["groupids"] = [g["groupid"] for g in found]
    return await api.call("host.get", p)


# items almost every host has: the ping results themselves, and a pulse to tell a Zabbix server
# that is collecting from one whose web page is all that still runs
PULSE = ["icmpping", "agent.ping", "system.uptime", "system.net.uptime", "system.hw.uptime", "zabbix[host,"]


async def read_pings(api, hostids):
    """The ICMP items of Zabbix's own templates (icmpping, icmppingloss, icmppingsec), and the
    time of the newest value seen."""
    out, newest = {}, 0
    for ids in _chunks(hostids):
        rows = await api.call("item.get", {"output": ["hostid", "key_", "lastvalue", "lastclock"], "hostids": ids, "monitored": True,
                                           "search": {"key_": PULSE}, "searchByAny": True, "startSearch": True})
        for r in rows:
            at = int(r.get("lastclock") or 0)
            if not at:
                continue
            newest = max(newest, at)
            kind = r["key_"].split("[")[0]
            if not kind.startswith("icmpping"):
                continue
            rec = out.setdefault(r["hostid"], {})
            try:
                v = float(r["lastvalue"])
            except (TypeError, ValueError):
                continue
            if kind == "icmpping":
                rec["up"], rec["at"] = v > 0, at
            elif kind == "icmppingloss":
                rec["loss"] = v
            elif kind == "icmppingsec":
                rec["rtt"] = round(v * 1000, 1)
    return out, newest


async def read_problems(api, level, hostids=None):
    p = {"output": ["eventid", "objectid", "clock", "name", "severity", "acknowledged", "opdata"], "source": 0, "object": 0,
         "severities": list(range(level, 6)), "suppressed": False, "sortfield": ["eventid"], "sortorder": "DESC", "limit": 1000}
    if hostids is not None:
        p["hostids"] = hostids
    probs = await api.call("problem.get", p)
    trig = {}
    for ids in _chunks({x["objectid"] for x in probs}):
        for t in await api.call("trigger.get", {"output": ["triggerid", "manual_close"], "triggerids": ids, "monitored": True,
                                                "skipDependent": True, "selectHosts": ["hostid", "host", "name"]}):
            trig[t["triggerid"]] = t
    # a problem whose trigger did not come back is disabled, or only follows from another one
    return [(x, trig[x["objectid"]]) for x in probs if x["objectid"] in trig]


def _iso(clock):
    return dt.datetime.fromtimestamp(int(clock), dt.timezone.utc).isoformat()


def problem_record(x, t, web):
    zh = (t.get("hosts") or [{}])[0]
    objs = []
    for h in t.get("hosts") or []:
        for o in (LIVE.match.get(h["hostid"]) or {}).get("objs", []):
            if o not in objs:
                objs.append(o)
    lvl = int(x["severity"])
    return {"id": x["eventid"], "name": x["name"], "severity": SEV[lvl], "level": lvl, "since": _iso(x["clock"]),
            "acked": x.get("acknowledged") in ("1", 1, True), "opdata": x.get("opdata") or "",
            "zhost": zh.get("name") or zh.get("host") or "", "objs": objs, "site": objs[0]["site"] if objs else None,
            "url": f"{web}/tr_events.php?triggerid={quote(str(x['objectid']))}&eventid={quote(str(x['eventid']))}" if web else None}


def availability(z):
    """up, down or None: ping if the host has it, else the state of its agent and SNMP interfaces."""
    p = LIVE.pings.get(z["hostid"]) or {}
    if "up" in p and time.time() - p["at"] < TRUST_AGE:
        return "up" if p["up"] else "down"
    av = {str(i.get("available")) for i in z.get("interfaces") or []}
    return "up" if "1" in av else "down" if "2" in av else None


def publish(problems, **status):
    """Put the picture in STATE, and wake the browsers only if something in it changed."""
    objects = {}
    for hid, m in LIVE.match.items():
        z = LIVE.hosts.get(hid)
        for o in m["objs"]:
            p = LIVE.pings.get(hid) or {}
            objects.setdefault(o["key"], {"hostid": hid, "host": z.get("name") or z["host"], "state": availability(z),
                                          "rtt": p.get("rtt"), "loss": p.get("loss"), "maintenance": str(z.get("maintenance_status")) == "1"})
    for p in problems:
        for o in p["objs"]:
            rec = objects.setdefault(o["key"], {"hostid": None, "host": p["zhost"], "state": None})
            rec["level"] = max(rec.get("level", 0), p["level"])
            rec["n"] = rec.get("n", 0) + 1
    Z = empty(on=True, ok=True, problems=problems, objects=objects, hosts=len(LIVE.hosts),
              matched=sum(1 for m in LIVE.match.values() if m["objs"]), polled=now().isoformat(), **status)
    sig = json.dumps([Z["ok"], [(p["id"], p["level"], p["acked"], p["name"], p["opdata"]) for p in problems],
                      sorted((k, v.get("state"), v.get("level")) for k, v in objects.items())], default=str)
    STATE.zabbix = Z
    if sig != LIVE.sig:
        LIVE.sig = sig
        STATE.bump()


def summary():
    """The part of the picture every browser needs. The rest is asked for when a sheet opens."""
    Z, cfg = STATE.zabbix, cfg_now()
    if not Z["on"]:
        return {"on": False}
    return {"on": True, "ok": Z["ok"], "error": Z["error"], "since_error": Z.get("since_error"), "polled": Z["polled"],
            "demo": Z["demo"], "min_severity": cfg.get("min_severity", "Average"), "popup": cfg.get("popup", True),
            "sound": bool(cfg.get("sound")), "problems": Z["problems"],
            "objects": {k: {a: v.get(a) for a in ("state", "level", "n") if v.get(a) is not None} for k, v in Z["objects"].items()
                        if v.get("state") or v.get("level")}}


# --------------------------------------------------------------------------- polling
async def poll():
    cfg = cfg_now()
    tok = token_of(cfg)
    if not cfg.get("url") or not tok:
        raise ZabbixError("Enter the address and the API token in Settings")
    key = (cfg["url"], tok, bool(cfg.get("verify_tls", True)), cfg.get("groups") or "", json.dumps(cfg.get("map") or {}, sort_keys=True))
    if LIVE.key != key:
        old = LIVE.reset()
        if old:
            await old.close()
        LIVE.api = Api(cfg["url"], tok, cfg.get("verify_tls", True))
        LIVE.key = key
    api = LIVE.api
    if api.version is None:
        await api.connect()
    if not LIVE.hosts_at or time.monotonic() - LIVE.hosts_at > HOSTS_EVERY:
        hosts = await read_hosts(api, cfg.get("groups"))
        LIVE.hosts = {h["hostid"]: h for h in hosts}
        LIVE.match = match(hosts, cfg.get("map") or {})
        LIVE.hosts_at = time.monotonic()
    ids = [i for i, m in LIVE.match.items() if m["objs"]]
    LIVE.pings, LIVE.newest = await read_pings(api, ids) if ids else ({}, 0)
    if LIVE.newest and time.time() - LIVE.newest > max(TRUST_AGE, 4 * int(cfg.get("interval") or 30)):
        raise ZabbixError(f"Zabbix answers, but its newest value is {int((time.time() - LIVE.newest) / 60)} minutes old. "
                          "Check that zabbix-server is running, and the clocks of both servers")
    level = sev_level(cfg.get("min_severity", "Average"))
    rows = await read_problems(api, level, list(LIVE.hosts) if cfg.get("groups") else None)
    out = [problem_record(x, t, api.web) for x, t in rows if (LIVE.match.get((t.get("hosts") or [{}])[0].get("hostid")) or {}).get("how") != "ignored"]
    publish(out, version=api.version, url=api.web)


async def loop():
    await asyncio.sleep(4)
    while True:
        cfg = cfg_now()
        wait = max(10, int(cfg.get("interval") or 30))
        try:
            if config.DEMO_MODE:
                Demo.tick()
                wait = 5
            elif cfg.get("enabled"):
                await poll()
                LIVE.fails = 0
            elif STATE.zabbix["on"]:
                old = LIVE.reset()
                if old:
                    await old.close()
                LIVE.sig, STATE.zabbix = None, empty()
                STATE.bump()
        except Exception as e:  # keep asking whatever happens
            failed(e if isinstance(e, ZabbixError) else ZabbixError(f"{type(e).__name__}: {e}"))
            if not isinstance(e, ZabbixError):
                log.exception("Zabbix poll")
        try:
            await asyncio.wait_for(WAKE.wait(), timeout=wait)
        except asyncio.TimeoutError:
            pass
        WAKE.clear()


def failed(e):
    """Keep the last picture, and say plainly that it is old: a silent screen has to mean "all is
    well", never "nobody is looking"."""
    LIVE.fails += 1
    if LIVE.api:
        LIVE.api.version = None  # connect again, the server may have been upgraded
    Z = dict(STATE.zabbix, on=True)
    if LIVE.fails == 1:
        log.warning("Zabbix: %s", e)
        Z["since_error"] = now().isoformat()
    changed = Z.get("error") != str(e)[:300]
    Z["error"] = str(e)[:300]
    if LIVE.fails >= 3 or Z["ok"] is None:  # one lost request is not an outage
        changed = changed or Z["ok"] is not False
        Z["ok"] = False
    STATE.zabbix = Z
    if changed and Z["ok"] is False:
        LIVE.sig = None
        STATE.bump()


def reload():
    """The settings changed: forget the connection's host list and poll at once."""
    LIVE.hosts_at = 0.0
    LIVE.fails = 0
    LIVE.sig = None
    LIVE.detail = {}
    if STATE.zabbix.get("error"):
        STATE.zabbix = dict(STATE.zabbix, error=None, ok=None)
    WAKE.set()


def vouches(keys):
    """Zabbix reaches a device NetTwin cannot reach from where it stands: (rtt ms, loss 0..1) or None.

    The firewalls and most hosts of this network live in a VPN the monitoring server may have no
    route to. Without this they would all be reported down."""
    if config.DEMO_MODE or not STATE.zabbix.get("ok") or not cfg_now().get("trust_ping", True):
        return None
    for k in keys:
        hid = (STATE.zabbix["objects"].get(k) or {}).get("hostid")
        if hid in LIVE.hosts and availability(LIVE.hosts[hid]) == "up":
            p = LIVE.pings.get(hid) or {}
            return p.get("rtt"), (p.get("loss") or 0.0) / 100
    return None


def blind():
    """Zabbix was to say whether the unreachable is really down, and it is not answering.

    What only Zabbix can reach is then unknown. Calling it down would send an alert for every
    firewall and host each time the Zabbix server restarts."""
    c = cfg_now()
    return bool(not config.DEMO_MODE and c.get("enabled") and c.get("trust_ping", True) and not STATE.zabbix.get("ok"))


# --------------------------------------------------------------------------- on request
async def test(cfg):
    """Try settings that are not saved yet, one step at a time, and say how far it got."""
    api = Api(cfg.get("url"), token_of(cfg), cfg.get("verify_tls", True))
    try:
        v = await api.connect()
        hosts = await read_hosts(api, cfg.get("groups"))
        m = match(hosts, cfg.get("map") or {})
        rows = await read_problems(api, sev_level(cfg.get("min_severity", "Average")))
        return {"ok": True, "version": v, "url": api.url, "hosts": len(hosts), "matched": sum(1 for x in m.values() if x["objs"]),
                "problems": len(rows),
                "note": "The token works but sees no hosts. Give its user read access to the host groups." if not hosts else ""}
    except ZabbixError as e:
        return {"ok": False, "error": str(e), "version": api.version}
    finally:
        await api.close()


def mapping():
    """Every Zabbix host and what it was tied to, for the page where a wrong match is corrected."""
    if config.DEMO_MODE:
        return Demo.mapping()
    out = []
    for hid, z in LIVE.hosts.items():
        m = LIVE.match.get(hid) or {"objs": [], "how": None}
        out.append({"hostid": hid, "host": z["host"], "name": z.get("name") or z["host"], "how": m["how"], "state": availability(z),
                    "ip": next((i["ip"] for i in z.get("interfaces") or [] if i.get("ip")), ""),
                    "objs": [{k: o[k] for k in ("kind", "key", "name", "site")} for o in m["objs"]]})
    return sorted(out, key=lambda r: (bool(r["objs"]), r["name"].lower()))


# the values worth a line in a sheet, in the order they are shown
WANTED = ["icmpping", "icmppingsec", "icmppingloss", "system.cpu.util", "vm.memory.util", "vm.memory.size[pavailable]",
          "vm.memory.utilization", "sensor.temp", "system.uptime", "system.hw.uptime", "system.net.uptime", "agent.ping",
          "zabbix[host,snmp,available]", "vfs.fs"]


def _rank(key):
    base = key.split("[")[0]
    return WANTED.index(base) if base in WANTED else next((i for i, w in enumerate(WANTED) if key.startswith(w)), 99)


async def detail(key):
    """One device or host: all its open problems whatever their severity, its latest values, and
    what happened to it in the last seven days."""
    if config.DEMO_MODE:
        return Demo.detail(key)
    Z = STATE.zabbix
    rec = Z["objects"].get(key)
    if not Z["on"] or not rec or not rec.get("hostid") or not LIVE.api:
        return {"known": False}
    at, data = LIVE.detail.get(key, (0, None))
    if data and time.monotonic() - at < 20:
        return data
    api, hid = LIVE.api, rec["hostid"]
    probs, items, events = await asyncio.gather(
        read_problems(api, 0, [hid]),
        api.call("item.get", {"output": ["name", "key_", "lastvalue", "lastclock", "units"], "hostids": [hid], "monitored": True,
                              "search": {"key_": WANTED}, "searchByAny": True, "startSearch": True, "sortfield": "name", "limit": 300}),
        api.call("event.get", {"output": ["eventid", "name", "clock", "severity", "r_eventid"], "hostids": [hid], "source": 0, "object": 0,
                               "value": 1, "time_from": int(time.time()) - 7 * 86400, "sortfield": ["clock", "eventid"],
                               "sortorder": "DESC", "limit": 12}))
    vals = sorted((i for i in items if int(i.get("lastclock") or 0)), key=lambda i: (_rank(i["key_"]), i["name"]))
    data = {"known": True, "host": rec["host"], "state": rec.get("state"), "maintenance": rec.get("maintenance"),
            "problems": [problem_record(x, t, api.web) for x, t in probs],
            "items": [{"name": i["name"], "key": i["key_"], "value": i["lastvalue"], "units": i["units"], "at": _iso(i["lastclock"])} for i in vals[:14]],
            "events": [{"name": e["name"], "severity": SEV[int(e["severity"])], "at": _iso(e["clock"]), "over": str(e.get("r_eventid") or "0") != "0"} for e in events],
            "url": f"{api.web}/zabbix.php?action=latest.view&hostids%5B%5D={quote(str(hid))}&filter_set=1"}
    if len(LIVE.detail) > 200:
        LIVE.detail.clear()
    LIVE.detail[key] = (time.monotonic(), data)
    return data


async def acknowledge(eventid, message, user):
    text = f"{user} (NetTwin): {message or 'seen'}"[:2000]
    if config.DEMO_MODE:
        return Demo.ack(eventid)
    if eventid not in {p["id"] for p in STATE.zabbix["problems"]}:
        raise ZabbixError("This problem is not open any more")
    await LIVE.api.call("event.acknowledge", {"eventids": [eventid], "action": 2 | 4, "message": text})
    for p in STATE.zabbix["problems"]:
        if p["id"] == eventid:
            p["acked"] = True
    LIVE.detail = {}
    LIVE.sig = None
    STATE.bump()
    WAKE.set()


# --------------------------------------------------------------------------- demo
class Demo:
    """Stands in for a Zabbix server when DEMO_MODE is on. Quiet until a scenario is started."""
    open = {}
    seq = 9000

    RISKS = {
        "zabbix_medium": [("DC-PORTSAID01-CE01", 3, "High memory utilization (>90% for 5m)", "Current: 93.1 %")],
        "zabbix_high": [("DC-ISMAILIA01-FW01", 4, "FortiGate: CPU utilization is above 90% for 5 minutes", "Current: 96 %")],
        "zabbix_many": [("DC-SUEZ01-CE01", 5, "Cisco IOS: Power supply 1 is in critical state", ""),
                        ("BR-KAP01-SW01", 4, "Interface gi1/0/24: High error rate (>2 for 5m)", "Errors: 41 /s"),
                        ("DC-PORTSAID01-A-SW01", 3, "Temperature is above warning threshold: >55", "Current: 58 °C"),
                        ("VTS-SCA-KP01", 4, "Zabbix agent is not available (for 3m)", ""),
                        ("BR-SHALOFA-SW01", 3, "Interface gi1/0/1: Ethernet has changed to lower speed", "100 Mbps")],
    }

    @classmethod
    def start(cls, scenario):
        for name, lvl, text, op in cls.RISKS[scenario]:
            if any(p["name"] == text and p["zhost"] == name for p in cls.open.values()):
                continue
            objs = index()[1].get(_plain(name), [])
            cls.seq += 1
            cls.open[str(cls.seq)] = {"id": str(cls.seq), "name": text, "severity": SEV[lvl], "level": lvl, "since": now().isoformat(),
                                      "acked": False, "opdata": op, "zhost": name, "objs": objs, "site": objs[0]["site"] if objs else None, "url": None}
        cls.tick()

    @classmethod
    def stop(cls):
        cls.open.clear()
        cls.tick()

    @classmethod
    def ack(cls, eventid):
        if eventid not in cls.open:
            raise ZabbixError("This problem is not open any more")
        cls.open[eventid] = dict(cls.open[eventid], acked=True)
        cls.tick()

    @classmethod
    def tick(cls):
        level = sev_level(cfg_now().get("min_severity", "Average"))
        probs = sorted((p for p in cls.open.values() if p["level"] >= level), key=lambda p: -int(p["id"]))
        objects = {n: {"hostid": n, "host": n, "state": "up" if d.get("status") == "up" else "down" if d.get("status") == "down" else None}
                   for n, d in STATE.devices.items() if (STATE.cfg.get(n) or {}).get("ip")}
        for p in probs:
            for o in p["objs"]:
                rec = objects.setdefault(o["key"], {"hostid": o["key"], "host": o["name"], "state": (STATE.hosts.get(o["key"]) or {}).get("status")})
                rec["level"], rec["n"] = max(rec.get("level", 0), p["level"]), rec.get("n", 0) + 1
        sig = json.dumps([[(p["id"], p["acked"]) for p in probs], level])
        STATE.zabbix = empty(on=True, ok=True, demo=True, version="demo", polled=now().isoformat(), problems=probs, objects=objects,
                             hosts=len(objects), matched=len(objects))
        if sig != LIVE.sig:
            LIVE.sig = sig
            STATE.bump()

    @classmethod
    def mapping(cls):
        by = index()[1]
        return [{"hostid": k, "host": k, "name": k, "how": "name", "state": v["state"], "ip": (STATE.cfg.get(k) or {}).get("ip") or "",
                 "objs": [{a: o[a] for a in ("kind", "key", "name", "site")} for o in by.get(_plain(k), [])]}
                for k, v in STATE.zabbix["objects"].items()]

    @classmethod
    def detail(cls, key):
        rec = STATE.zabbix["objects"].get(key)
        if not rec:
            return {"known": False}
        d = STATE.devices.get(key) or {}
        t = now().isoformat()
        row = lambda n, v, u: {"name": n, "key": "demo", "value": str(v), "units": u, "at": t}
        mine = [p for p in cls.open.values() if any(o["key"] == key for o in p["objs"])]
        said = lambda word, v: next((p["opdata"].split()[1] for p in mine if word in p["name"].lower() and p["opdata"].startswith("Current")), v)
        items = [row("ICMP ping", 1 if rec["state"] == "up" else 0, ""), row("ICMP response time", round((d.get("rtt") or 4) / 1000, 4), "s"),
                 row("CPU utilization", said("cpu", round(d.get("cpu") or random.uniform(8, 30), 1)), "%"),
                 row("Memory utilization", said("memory", round(d.get("mem") or 40, 1)), "%"),
                 row("Uptime", int(d.get("uptime") or 8.2e6), "uptime")]
        return {"known": True, "host": rec["host"], "state": rec["state"], "maintenance": False, "items": items, "url": None,
                "problems": mine, "events": []}
