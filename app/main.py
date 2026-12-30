"""NetTwin: web API and start-up."""

import asyncio
import datetime as dt
import functools
import hashlib
import json
import logging
import os
import re

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from itsdangerous import BadSignature, SignatureExpired, TimestampSigner
from sqlalchemy import desc, select

from . import agent, alerts, basemap, config, crypto, discover, engine, logs, passwords, people, poller, rca, remote_auth, sdwan, sim, topo, zabbix
from .db import Audit, DeviceCfg, Finding, HostCfg, Incident, Problem, Sample, Session, Setting, Trend, User, init_db
from .state import STATE, now

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("nettwin")

if not config.SECRET_KEY:
    config.SECRET_KEY = "dev-only-" + "x" * 32
    log.warning("SECRET_KEY is not set. Set it in .env before using real SNMP credentials.")

app = FastAPI(title="NetTwin", docs_url=None, redoc_url=None)
signer = TimestampSigner(config.SECRET_KEY, salt="nettwin-session")
COOKIE = "nettwin_session"
SESSION_AGE = 12 * 3600
TASKS = []


# ---------------- start-up ----------------
@app.on_event("startup")
async def startup():
    await init_db()
    topo.load()
    STATE.reset(topo.TOPO)
    await passwords.sync_from_env()
    await engine.load_config()
    await logs.start_receivers()
    for coro in (engine.ping_loop(), engine.snmp_loop(), engine.host_loop(), engine.retention_loop(),
                 logs.flush_loop(), sdwan.sdwan_loop(), zabbix.loop(), people.loop(), rca.rca_loop(), agent.worker()):
        TASKS.append(asyncio.create_task(coro))
    TASKS.append(asyncio.create_task(discover.first_run()))
    TASKS.append(asyncio.create_task(basemap.warm(basemap.site_points())))
    log.info("NetTwin ready: %d devices, %d hosts%s", len(topo.TOPO.devices), len(topo.TOPO.hosts),
             " (DEMO MODE)" if config.DEMO_MODE else "")


@app.on_event("shutdown")
async def shutdown():
    for t in TASKS:
        t.cancel()


# ---------------- auth ----------------
async def current_user(request: Request):
    tok = request.cookies.get(COOKIE)
    if not tok:
        raise HTTPException(401, "Login required")
    try:
        raw = signer.unsign(tok, max_age=SESSION_AGE).decode()
    except (BadSignature, SignatureExpired):
        raise HTTPException(401, "Session expired")
    name, sv = raw.rsplit("|", 1) if "|" in raw else (raw, "")
    if remote_auth.is_enabled():
        try:
            pol = await remote_auth.get_policy(force=False)
        except remote_auth.RemoteAuthError as exc:
            raise HTTPException(401, str(exc))
        if pol is not None:
            if not pol["enabled"]:
                raise HTTPException(401, pol["message"] or "Access disabled by administrator")
            if sv != pol["session_version"]:
                raise HTTPException(401, "Session expired")
    async with Session() as s:
        u = (await s.execute(select(User).where(User.username == name))).scalar_one_or_none()
    if not u:
        raise HTTPException(401, "Login required")
    return u


async def admin(u: User = Depends(current_user)):
    if u.role != "admin":
        raise HTTPException(403, "Admin only")
    return u


async def audit(user, action, detail=""):
    async with Session() as s:
        s.add(Audit(user=user.username if hasattr(user, "username") else str(user), action=action, detail=detail[:2000]))
        await s.commit()


@app.post("/api/login")
async def login(body: dict, response: Response):
    name, pw = str(body.get("username", "")), str(body.get("password", ""))
    pol = None
    if remote_auth.is_enabled():
        try:
            pol = await remote_auth.get_policy(force=True)
        except remote_auth.RemoteAuthError as exc:
            raise HTTPException(503, str(exc))
        if pol is not None and not pol["enabled"]:
            raise HTTPException(403, pol["message"] or "Access disabled by administrator")
    async with Session() as s:
        u = (await s.execute(select(User).where(User.username == name))).scalar_one_or_none()
        if u and u.locked_until and u.locked_until > now():
            raise HTTPException(429, "Too many attempts. Try again in a few minutes.")
        ok = bool(u) and (remote_auth.verify_password(pw, pol) if pol is not None else crypto.check_password(pw, u.pw_hash))
        if not ok:
            if u:
                u.failed += 1
                if u.failed >= 8:
                    u.locked_until = now() + dt.timedelta(minutes=5)
                    u.failed = 0
                await s.commit()
            raise HTTPException(401, "Wrong username or password")
        u.failed = 0
        u.locked_until = None
        await s.commit()
    token_val = f"{name}|{pol['session_version']}" if pol is not None else name
    response.set_cookie(COOKIE, signer.sign(token_val).decode(), max_age=SESSION_AGE, httponly=True,
                        samesite="lax", secure=config.COOKIE_SECURE)
    return {"username": name, "role": u.role}


@app.post("/api/logout")
async def logout(response: Response):
    response.delete_cookie(COOKIE)
    return {"ok": True}


@app.get("/api/me")
async def me(u: User = Depends(current_user)):
    return {"username": u.username, "role": u.role, "demo": config.DEMO_MODE, "remote_auth": remote_auth.is_enabled()}


# ---------------- topology & live state ----------------
@app.get("/api/topology")
async def get_topology(u=Depends(current_user)):
    T = topo.TOPO
    return {k: T.data[k] for k in ("generated", "source", "root", "sites", "devices", "links", "hosts")}


def device_live(name):
    ds = STATE.devices[name]
    c = STATE.cfg.get(name, {})
    ports = {}
    for p, v in ds.get("ports", {}).items():
        if v.get("matched"):
            rec = {k: (round(v[k], 1) if isinstance(v.get(k), float) else v.get(k))
                   for k in ("oper", "admin", "in_bps", "out_bps", "util", "err_rate", "speed", "ifName") if k in v}
            if v.get("oper_src"):  # set when a trap moved this port, before SNMP could read it
                rec["oper_src"] = v["oper_src"]
                rec["oper_at"] = v["oper_at"].isoformat() if hasattr(v.get("oper_at"), "isoformat") else None
            ports[p] = rec
    out = {k: ds.get(k) for k in ("status", "cause", "rtt", "loss", "cpu", "mem", "uptime", "snmp_ok", "snmp_error",
                                    "sysname", "sysdescr", "ports_matched", "ha_members", "ha_sync", "ping_by")}
    for k in ("rtt", "cpu", "mem", "loss"):
        if isinstance(out.get(k), float):
            out[k] = round(out[k], 1)
    out["last_seen"] = ds["last_seen"].isoformat() if ds.get("last_seen") else None
    out["ip"] = c.get("ip")
    out["maintenance"] = c.get("maintenance", False)
    out["snmp"] = c.get("snmp_version") or ""
    out["ports"] = ports
    return out


@app.get("/api/state")
async def live_state(since: int = -1, u=Depends(current_user)):
    if since == STATE.version:
        return {"version": STATE.version, "unchanged": True}
    return await state_payload()


async def state_payload():
    """The whole live picture. One builder, so the poll and the stream can never disagree."""
    T = topo.TOPO
    async with Session() as s:
        probs = (await s.execute(select(Problem).where(Problem.ended.is_(None))
                                 .order_by(desc(Problem.started)))).scalars().all()
        incs = (await s.execute(select(Incident).where(Incident.status == "open")
                                .order_by(desc(Incident.started)))).scalars().all()
    return {
        "version": STATE.version,
        "time": now().isoformat(),
        "demo": config.DEMO_MODE,
        "devices": {n: device_live(n) for n in T.devices},
        "hosts": {k: {"status": v.get("status"), "rtt": v.get("rtt")} for k, v in STATE.hosts.items()},
        "problems": [problem_json(p) for p in probs],
        "incidents": [incident_json(i, brief=False) for i in incs],
        "findings": [{"id": f.get("id"), "kind": f["kind"], "severity": f["severity"], "title": f["title"], "root": f["root"],
                      "site": f["site"], "links": f["detail"].get("links", [])} for f in rca.CACHE.values()],
        "zabbix": zabbix.summary(),
    }


@app.get("/api/stream")
async def stream(request: Request, u=Depends(current_user)):
    """Server-sent events: the /api/state payload the moment STATE changes.

    One frame on connect, then one per version bump, and a ping every 15 s so a proxy keeps
    the connection open and the browser can tell a quiet network from a dead stream. The
    browser still polls /api/state as a fallback if this never connects or drops for good.
    """
    async def frames():
        yield "retry: 2000\n\n"
        last = None
        ev = STATE.watch()
        try:
            while True:
                if await request.is_disconnected():
                    break
                if STATE.version != last:
                    body = json.dumps(await state_payload(), default=str)
                    last = STATE.version
                    yield f"event: state\ndata: {body}\n\n"
                    continue
                try:
                    await asyncio.wait_for(ev.wait(), timeout=15)
                except asyncio.TimeoutError:
                    yield f"event: ping\ndata: {json.dumps({'version': STATE.version, 'time': now().isoformat()})}\n\n"
                finally:
                    STATE.unwatch(ev)
                    ev = STATE.watch()
        finally:
            STATE.unwatch(ev)

    return StreamingResponse(frames(), media_type="text/event-stream", headers={
        "Cache-Control": "no-store", "Connection": "keep-alive", "X-Accel-Buffering": "no"})


def iso(t):
    if t is None:
        return None
    if t.tzinfo is None:  # SQLite returns naive UTC values
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.isoformat()


def problem_json(p):
    return {"id": p.id, "key": p.key, "obj": p.obj, "site": p.site, "severity": p.severity, "title": p.title,
            "started": iso(p.started), "ended": iso(p.ended),
            "suppressed_by": p.suppressed_by, "acked_by": p.acked_by}


def incident_json(i, brief=True):
    d = {"id": i.id, "device": i.device, "site": i.site, "status": i.status, "drill": i.drill,
         "started": iso(i.started), "ended": iso(i.ended),
         "steps_total": len(i.plan.get("steps", [])),
         "steps_done": sum(1 for x in i.steps if x.get("state") in ("moved", "verified")),
         "steps_verified": sum(1 for x in i.steps if x.get("state") == "verified")}
    if not brief:
        d.update({"plan": i.plan, "steps": i.steps, "log": i.log})
    return d


# ---------------- problems ----------------
@app.get("/api/problems")
async def problems(active: int = 1, limit: int = 500, site: str = "", u=Depends(current_user)):
    q = select(Problem).order_by(desc(Problem.started)).limit(min(limit, 5000))
    if active:
        q = q.where(Problem.ended.is_(None))
    if site:
        q = q.where(Problem.site == site)
    async with Session() as s:
        return [problem_json(p) for p in (await s.execute(q)).scalars()]


@app.post("/api/problems/{pid}/ack")
async def ack(pid: int, u=Depends(current_user)):
    async with Session() as s:
        p = await s.get(Problem, pid)
        if not p:
            raise HTTPException(404)
        p.acked_by = u.username
        await s.commit()
    STATE.bump()
    return {"ok": True}


# ---------------- incidents & cable plan ----------------
@app.get("/api/incidents")
async def incidents(limit: int = 200, u=Depends(current_user)):
    async with Session() as s:
        rows = (await s.execute(select(Incident).order_by(desc(Incident.started)).limit(limit))).scalars()
        return [incident_json(i) for i in rows]


@app.get("/api/incidents/{iid}")
async def incident(iid: int, u=Depends(current_user)):
    async with Session() as s:
        i = await s.get(Incident, iid)
        if not i:
            raise HTTPException(404)
        return incident_json(i, brief=False)


@app.post("/api/incidents/{iid}/steps/{n}")
async def set_step(iid: int, n: int, body: dict, u=Depends(current_user)):
    state = body.get("state")
    if state not in ("pending", "moved"):
        raise HTTPException(400, "state must be pending or moved")
    async with Session() as s:
        i = await s.get(Incident, iid)
        if not i or n < 0 or n >= len(i.steps):
            raise HTTPException(404)
        steps = [dict(x) for x in i.steps]
        if steps[n].get("state") == "verified" and state == "moved":
            return incident_json(i, brief=False)
        steps[n].update({"state": state, "by": u.username, "at": now().isoformat()})
        st = i.plan["steps"][n]
        text = (f"{u.username}: cable {st.get('label') or ''} moved to {st['to_dev']} {st['to_port']}"
                if state == "moved" else f"{u.username}: step {n + 1} set back to pending")
        i.steps = steps
        i.log = i.log + [{"ts": now().isoformat(), "text": text}]
        await s.commit()
        if config.DEMO_MODE:
            key = (st["to_dev"], st["to_port"])
            (poller.Demo.patched.add if state == "moved" else poller.Demo.patched.discard)(key)
        res = incident_json(i, brief=False)
    engine.INCIDENT_CACHE.get(i.device, {}).update({"steps": steps})
    STATE.bump()
    return res


@app.post("/api/incidents/{iid}/note")
async def incident_note(iid: int, body: dict, u=Depends(current_user)):
    text = str(body.get("text", "")).strip()[:1000]
    if not text:
        raise HTTPException(400, "Empty note")
    async with Session() as s:
        i = await s.get(Incident, iid)
        if not i:
            raise HTTPException(404)
        i.log = i.log + [{"ts": now().isoformat(), "text": f"{u.username}: {text}"}]
        await s.commit()
        return incident_json(i, brief=False)


@app.post("/api/incidents/{iid}/close")
async def incident_close(iid: int, u=Depends(admin)):
    async with Session() as s:
        i = await s.get(Incident, iid)
        if not i:
            raise HTTPException(404)
        i.status = "closed"
        i.ended = i.ended or now()
        i.log = i.log + [{"ts": now().isoformat(), "text": f"{u.username}: closed"}]
        await s.commit()
    await audit(u, "incident.close", str(iid))
    STATE.bump()
    return {"ok": True}


@app.get("/api/plan/{name}")
async def what_if(name: str, u=Depends(current_user)):
    T = topo.TOPO
    if name not in T.devices:
        raise HTTPException(404)
    return T.plan(name)


@app.get("/api/plan/{name}/text")
async def what_if_text(name: str, u=Depends(current_user)):
    T = topo.TOPO
    if name not in T.devices:
        raise HTTPException(404)
    return Response(alerts.plan_text(T.plan(name), T), media_type="text/plain; charset=utf-8")


# ---------------- simulated configuration change set ----------------
# A change made in the console never leaves the browser tab that made it: the console sends the
# whole change set with each request, these two routes evaluate the topology with it in place and
# answer with the overlay, the impact and the report. Nothing is written: no row, no audit entry,
# no cache. There is therefore nothing to load at start-up and nothing to clear afterwards, and a
# reload starts from the live design because the tab no longer has a change set to send.
def _sim_rows(body, u):
    try:
        return sim.parse((body or {}).get("changes"), u.username)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/sim/evaluate")
async def post_sim_evaluate(body: dict | None = None, u=Depends(current_user)):
    """The overlay and the impact of a change set that lives in the caller's tab."""
    return sim.build_payload(_sim_rows(body, u))


@app.post("/api/sim/report")
async def post_sim_report(body: dict | None = None, u=Depends(current_user)):
    """The printable report of that same change set, rendered for the tab that holds it."""
    page = sim.report_html(_sim_rows(body, u))
    return Response(page, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-store"})


# ---------------- real ping from this server ----------------
# The simulator answers "should it work"; this answers "does it". Only addresses that are already in
# the topology, the IP list or the device settings can be pinged, so the page is not a scanner.
_PINGING = set()


@functools.lru_cache(maxsize=1)
def listed_ips():
    """Every address of the IP list, also those of virtual machines, which no port leads to."""
    return frozenset(r["ip"] for r in topo.ip_list().values() if r.get("ip"))


@app.post("/api/tools/ping")
async def tools_ping(body: dict, u=Depends(current_user)):
    ip = str((body or {}).get("ip") or "").strip()
    T = topo.TOPO
    known = {d.get("ip") for d in T.devices.values()} | {h.get("ip") for h in T.hosts} | listed_ips()
    async with Session() as s:
        known |= set((await s.execute(select(DeviceCfg.ip))).scalars())
    if not ip or ip not in known:
        raise HTTPException(400, "Only addresses in the port mapping, the IP list or the device settings can be pinged")
    if u.username in _PINGING:
        raise HTTPException(429, "A ping is already running")
    _PINGING.add(u.username)
    sent = 4
    try:
        if config.DEMO_MODE:
            group = [n for n, d in T.devices.items() if d.get("ip") == ip]
            if not group:
                h = next((h for h in T.hosts if h.get("ip") == ip), {})
                group = [c["dev"] for c in h.get("conns", [])]
            alive, rtt, loss = poller.Demo.ping(group) if group else (True, 0.8, 0.0)
        else:
            try:
                alive, rtt, loss = (await poller.ping_many([ip], count=sent)).get(ip, (False, None, 1.0))
            except Exception as exc:
                raise HTTPException(503, f"The server could not send a ping: {exc}")
    finally:
        _PINGING.discard(u.username)
    return {"ip": ip, "alive": alive, "sent": sent, "received": round(sent * (1 - (loss or 0))) if alive else 0,
            "avg_ms": round(rtt, 1) if rtt is not None else None, "demo": config.DEMO_MODE}


# ---------------- first-run setup ----------------
@app.get("/api/setup/status")
async def setup_status(u=Depends(current_user)):
    """What the last discovery found: what answered, what was filled, what did not answer."""
    return discover.status()


@app.post("/api/setup/discover")
async def setup_discover(u=Depends(admin)):
    """Probe the management addresses again, now. Fills only what is still unconfigured."""
    if discover.running():
        return {"ok": False, "running": True, "message": "a discovery run is already going"}
    asyncio.create_task(discover.run(trigger="manual"))
    await audit(u, "setup.discover", "manual")
    return {"ok": True, "running": True}


# ---------------- devices ----------------
def device_cfg_json(r):
    return {"name": r.name, "ip": r.ip, "enabled": r.enabled, "maintenance": r.maintenance,
            "snmp_version": r.snmp_version, "has_community": bool(r.community), "v3_user": r.v3_user,
            "v3_level": r.v3_level, "v3_auth_proto": r.v3_auth_proto, "v3_priv_proto": r.v3_priv_proto,
            "has_auth_key": bool(r.v3_auth_key), "has_priv_key": bool(r.v3_priv_key),
            "port_overrides": r.port_overrides or {}}


@app.get("/api/devices")
async def devices(u=Depends(current_user)):
    async with Session() as s:
        rows = {r.name: r for r in (await s.execute(select(DeviceCfg))).scalars()}
    T = topo.TOPO
    out = []
    for name, d in T.devices.items():
        r = rows.get(name)
        out.append({**{k: d.get(k) for k in ("name", "site", "kind", "model", "stack", "ha_peer", "placeholder")},
                    "site_name": T.site_name(d["site"]), "cfg": device_cfg_json(r) if r else None,
                    "live": device_live(name)})
    return out


def _apply_snmp_fields(r, body):
    if "snmp_version" in body:
        if body["snmp_version"] not in ("", "2c", "3"):
            raise HTTPException(400, "snmp_version must be '', '2c' or '3'")
        r.snmp_version = body["snmp_version"]
    if body.get("community"):
        r.community = crypto.enc(body["community"])
    for k in ("v3_user", "v3_level", "v3_auth_proto", "v3_priv_proto"):
        if k in body and body[k] is not None:
            setattr(r, k, str(body[k]))
    if body.get("v3_auth_key"):
        r.v3_auth_key = crypto.enc(body["v3_auth_key"])
    if body.get("v3_priv_key"):
        r.v3_priv_key = crypto.enc(body["v3_priv_key"])


@app.put("/api/devices/{name}")
async def update_device(name: str, body: dict, u=Depends(admin)):
    async with Session() as s:
        r = await s.get(DeviceCfg, name)
        if not r:
            raise HTTPException(404)
        if "ip" in body:
            ip = str(body["ip"] or "").strip() or None
            r.ip = ip
        for k in ("enabled", "maintenance"):
            if k in body:
                setattr(r, k, bool(body[k]))
        if "port_overrides" in body and isinstance(body["port_overrides"], dict):
            r.port_overrides = {str(k): str(v) for k, v in body["port_overrides"].items() if v}
        _apply_snmp_fields(r, body)
        await s.commit()
    await audit(u, "device.update", f"{name}: {', '.join(k for k in body if 'key' not in k and k != 'community')}")
    await engine.load_config()
    return {"ok": True}


@app.post("/api/devices/bulk-snmp")
async def bulk_snmp(body: dict, u=Depends(admin)):
    names = body.get("names") or []
    async with Session() as s:
        for n in names:
            r = await s.get(DeviceCfg, n)
            if r:
                _apply_snmp_fields(r, body)
        await s.commit()
    await audit(u, "device.bulk_snmp", f"{len(names)} devices, version {body.get('snmp_version')}")
    await engine.load_config()
    return {"ok": True, "count": len(names)}


@app.post("/api/devices/{name}/test-snmp")
async def test_snmp(name: str, u=Depends(admin)):
    T = topo.TOPO
    if name not in T.devices:
        raise HTTPException(404)
    gid = T.group_of(name)
    members = T.poll_groups[gid]
    c = STATE.cfg.get(name, {})
    if config.DEMO_MODE:
        scal, tables = poller.Demo.snmp(gid, members)
    else:
        if not c.get("ip") or not c.get("snmp_version"):
            raise HTTPException(400, "Set the IP and the SNMP settings first")
        try:
            scal, tables = await poller.snmp_fetch(c["ip"], c, timeout=3, retries=1)
        except Exception as e:
            return {"ok": False, "error": str(e)}
    poller.apply_snmp(gid, members, scal, tables, {m: STATE.cfg.get(m, {}).get("overrides", {}) for m in members})
    ds = STATE.devices[name]
    unmatched = [p for p, v in ds.get("ports", {}).items() if not v.get("matched")]
    return {"ok": True, "sysName": scal.get("sysName"), "sysDescr": scal.get("sysDescr"),
            "interfaces": len(tables.get("ifName", {})), "matched": ds.get("ports_matched"),
            "unmatched": unmatched, "if_names": sorted(tables.get("ifName", {}).values())}


# ---------------- hosts ----------------
@app.get("/api/hosts")
async def hosts(u=Depends(current_user)):
    T = topo.TOPO
    return [{**h, "site_name": T.site_name(h["site"]), "ping": STATE.host_cfg.get(h["key"], True),
             "status": STATE.hosts[h["key"]].get("status"), "rtt": STATE.hosts[h["key"]].get("rtt")}
            for h in T.hosts]


@app.post("/api/hosts/ping")
async def hosts_ping(body: dict, u=Depends(admin)):
    keys = set(body.get("keys") or [])
    site = body.get("site")
    on = bool(body.get("ping"))
    async with Session() as s:
        for h in topo.TOPO.hosts:
            if h["key"] in keys or (site and h["site"] == site):
                r = await s.get(HostCfg, h["key"])
                if r:
                    r.ping = on
        await s.commit()
    await engine.load_config()
    return {"ok": True}


# ---------------- history ----------------
@app.get("/api/history")
async def history(obj: str, metric: str, hours: int = 24, u=Depends(current_user)):
    hours = max(1, min(hours, 24 * 366))
    since = now() - dt.timedelta(hours=hours)
    async with Session() as s:
        if hours <= 48:
            rows = (await s.execute(select(Sample.ts, Sample.value).where(
                Sample.obj == obj, Sample.metric == metric, Sample.ts >= since).order_by(Sample.ts))).all()
            pts = [[iso(r[0]), r[1]] for r in rows]
        else:
            rows = (await s.execute(select(Trend.hour, Trend.vavg, Trend.vmin, Trend.vmax).where(
                Trend.obj == obj, Trend.metric == metric, Trend.hour >= since).order_by(Trend.hour))).all()
            pts = [[iso(r[0]), r[1], r[2], r[3]] for r in rows]
    return {"obj": obj, "metric": metric, "points": pts}


# ---------------- settings, users, audit ----------------
SECRET_PATHS = [("alerts", "email", "password"), ("alerts", "telegram", "token"), ("sdwan", "password"), ("ai", "api_key"),
                ("zabbix", "token"), ("ad", "token_hash")]


def _get(d, path):
    for k in path:
        d = (d or {}).get(k)
    return d


def _set(d, path, v):
    for k in path[:-1]:
        d = d.setdefault(k, {})
    d[path[-1]] = v


def _mask(sets):
    import copy
    out = copy.deepcopy(sets)
    for path in SECRET_PATHS:
        if _get(out, path):
            _set(out, path, "********")
    return out


@app.get("/api/settings")
async def get_settings(u=Depends(admin)):
    return _mask(STATE.settings)


@app.put("/api/settings")
async def put_settings(body: dict, u=Depends(admin)):
    if "zabbix" in body:
        try:
            body["zabbix"] = zabbix.seal({**STATE.settings.get("zabbix", {}), **body["zabbix"]}, STATE.settings.get("zabbix", {}))
        except zabbix.ZabbixError as e:
            raise HTTPException(400, str(e))
    if "ad" in body:  # only this one is set by hand; the token has a button of its own
        try:
            days = int(body["ad"].get("keep_days"))
        except (TypeError, ValueError, AttributeError):
            raise HTTPException(400, "Give the number of days to keep sign-ins")
        if not 1 <= days <= 3650:
            raise HTTPException(400, "Sign-ins can be kept from 1 to 3650 days")
        body["ad"] = {**STATE.settings.get("ad", {}), "keep_days": days}
    async with Session() as s:
        for key in ("thresholds", "alerts", "keep", "logs", "sdwan", "ai", "zabbix", "ad"):
            if key not in body:
                continue
            new = body[key]
            for path in SECRET_PATHS:
                if path[0] == key and _get(new, path[1:]) == "********":
                    _set(new, path[1:], _get(STATE.settings, path) or "")
            r = await s.get(Setting, key)
            if r:
                r.value = new
            else:
                s.add(Setting(key=key, value=new))
        await s.commit()
    await audit(u, "settings.update", ", ".join(body))
    await engine.load_config()
    if "zabbix" in body:
        zabbix.reload()
    return {"ok": True}


@app.post("/api/settings/test-alert")
async def test_alert(u=Depends(admin)):
    res = await alerts.send("[TEST] NetTwin", f"Test alert sent by {u.username} at {now():%Y-%m-%d %H:%M} UTC.")
    return {"results": res or {"note": "No alert channel is enabled"}}


@app.post("/api/settings/resync")
async def resync(u=Depends(admin)):
    topo.load()
    STATE.reset(topo.TOPO)
    await engine.load_config()
    await audit(u, "topology.resync", topo.TOPO.data.get("generated", ""))
    return {"ok": True, "devices": len(topo.TOPO.devices), "hosts": len(topo.TOPO.hosts),
            "generated": topo.TOPO.data.get("generated")}


@app.post("/api/me/password")
async def change_my_password(body: dict, u: User = Depends(current_user)):
    cur = str(body.get("current_password", ""))
    new = str(body.get("new_password", ""))
    if not crypto.check_password(cur, u.pw_hash):
        raise HTTPException(400, "Current password is wrong")
    if len(new) < 8:
        raise HTTPException(400, "New password must be 8+ characters")
    await passwords.set_user_password(u.username, new, role=u.role)
    await audit(u, "user.password_self", u.username)
    return {"ok": True}


@app.get("/api/users")
async def users(u=Depends(admin)):
    async with Session() as s:
        return [{"username": x.username, "role": x.role} for x in (await s.execute(select(User))).scalars()]


@app.post("/api/users")
async def add_user(body: dict, u=Depends(admin)):
    name, pw, role = str(body.get("username", "")).strip(), str(body.get("password", "")), body.get("role", "viewer")
    if not name or len(pw) < 8 or role not in ("admin", "viewer"):
        raise HTTPException(400, "Username, a password of 8+ characters and role admin/viewer are required")
    async with Session() as s:
        x = (await s.execute(select(User).where(User.username == name))).scalar_one_or_none()
        if x:
            x.pw_hash, x.role, x.failed, x.locked_until = crypto.hash_password(pw), role, 0, None
        else:
            s.add(User(username=name, pw_hash=crypto.hash_password(pw), role=role))
        await s.commit()
    await audit(u, "user.save", f"{name} ({role})")
    return {"ok": True}


@app.post("/api/users/bulk-password")
async def bulk_password(body: dict, u=Depends(admin)):
    pw = str(body.get("password", ""))
    if len(pw) < 8:
        raise HTTPException(400, "Password of 8+ characters is required")
    count = await passwords.set_all_passwords(pw)
    await audit(u, "user.bulk_password", f"{count} user(s)")
    return {"ok": True, "count": count}


@app.delete("/api/users/{name}")
async def del_user(name: str, u=Depends(admin)):
    if name == u.username:
        raise HTTPException(400, "You cannot delete yourself")
    async with Session() as s:
        x = (await s.execute(select(User).where(User.username == name))).scalar_one_or_none()
        if x:
            await s.delete(x)
            await s.commit()
    await audit(u, "user.delete", name)
    return {"ok": True}


@app.get("/api/audit")
async def get_audit(u=Depends(admin)):
    async with Session() as s:
        rows = (await s.execute(select(Audit).order_by(desc(Audit.ts)).limit(300))).scalars()
        return [{"ts": iso(r.ts), "user": r.user, "action": r.action, "detail": r.detail} for r in rows]


# ---------------- logs, findings, AI ----------------
def _since(minutes):
    return now() - dt.timedelta(minutes=int(minutes)) if minutes else None


@app.get("/api/logs")
async def get_logs(device: str = "", site: str = "", q: str = "", etype: str = "", max_sev: int | None = None,
                   minutes: int = 1440, before_id: int | None = None, limit: int = 300, u=Depends(current_user)):
    rows = await logs.search(device=device or None, site=site or None, text=q or None, etype=etype or None,
                             max_sev=max_sev, since=_since(minutes), before_id=before_id, limit=limit)
    return [logs.event_json(r) for r in rows]


@app.get("/api/logs/stats")
async def log_stats(u=Depends(current_user)):
    last = logs.recent(minutes=60)
    by_dev, by_type = {}, {}
    for r in last:
        by_dev[r["device"] or r["src"]] = by_dev.get(r["device"] or r["src"], 0) + 1
        by_type[r["etype"]] = by_type.get(r["etype"], 0) + 1
    return {"received": logs.STATS["received"], "dropped": logs.STATS["dropped"], "unknown_sources": logs.STATS["unknown_src"],
            "by_source": dict(logs.STATS["by_source"]), "last_hour": len(last),
            "top_devices": sorted(by_dev.items(), key=lambda x: -x[1])[:10], "by_type": by_type,
            "syslog_port": config.SYSLOG_PORT, "trap_port": config.TRAP_PORT,
            "receivers": logs.RECV}


def finding_json(r, full=False):
    d = {"id": r.id, "kind": r.kind, "severity": r.severity, "title": r.title, "root": r.root, "site": r.site,
         "started": iso(r.started), "ended": iso(r.ended), "has_ai": bool(r.ai_summary),
         "summary": (r.detail or {}).get("summary")}
    if full:
        d.update({"detail": r.detail, "evidence": r.evidence, "ai_summary": r.ai_summary, "ai_at": iso(r.ai_at)})
    return d


@app.get("/api/findings")
async def findings(status: str = "open", hours: int = 72, u=Depends(current_user)):
    q = select(Finding).order_by(desc(Finding.started)).limit(500)
    if status == "open":
        q = q.where(Finding.ended.is_(None))
    else:
        q = q.where(Finding.started >= now() - dt.timedelta(hours=hours))
    async with Session() as s:
        rows = (await s.execute(q)).scalars().all()
    return [finding_json(r) for r in rows]


@app.get("/api/findings/{fid}")
async def finding(fid: int, u=Depends(current_user)):
    async with Session() as s:
        r = await s.get(Finding, fid)
    if not r:
        raise HTTPException(404)
    return finding_json(r, full=True)


@app.post("/api/findings/{fid}/analyze")
async def finding_analyze(fid: int, u=Depends(current_user)):
    res = await agent.analyze_finding(fid)
    if res is None:
        raise HTTPException(404)
    await audit(u, "ai.analyze", f"finding {fid}")
    return res


@app.post("/api/ai/chat")
async def ai_chat(body: dict, u=Depends(current_user)):
    q = (body.get("question") or "").strip()
    if not q:
        raise HTTPException(400, "Empty question")
    res = await agent.investigate(q[:2000], history=body.get("history") or [])
    await audit(u, "ai.chat", q[:200])
    return res


@app.get("/api/ai/status")
async def ai_status(u=Depends(current_user)):
    c = STATE.settings.get("ai", {})
    return {"enabled": bool(c.get("enabled")), "model": c.get("model"), "language": c.get("language"),
            "queue": agent.QUEUE.qsize(), **agent.STATUS}


@app.post("/api/ai/test")
async def ai_test(u=Depends(admin)):
    return await agent.test_model()


@app.get("/api/sdwan")
async def get_sdwan(u=Depends(current_user)):
    return {"status": {k: v for k, v in STATE.sdwan.items() if k != "devices"}, "tunnels": list(STATE.tunnels.values())}


# ---------------- Zabbix ----------------
# ---------------- people: accounts of the Active Directory and their sign-ins (app/people.py) ----------------
WINDOWS_TOOLS = os.path.realpath(os.path.join(os.path.dirname(__file__), "..", "tools", "windows"))


@app.get("/tools/windows/{name}")
async def windows_tool(name: str):
    """The scripts, for a domain controller to fetch. They hold no address and no token."""
    if name not in ("Install-NetTwinForwarder.ps1", "NetTwin-Forwarder.ps1"):
        raise HTTPException(404, "No such script")
    return FileResponse(os.path.join(WINDOWS_TOOLS, name), media_type="text/plain; charset=utf-8", headers={"Cache-Control": "no-cache"})


@app.post("/api/ingest/windows")
async def ingest_windows(request: Request):
    if not people.token_ok(request.headers.get("authorization")):
        await asyncio.sleep(0.5)
        raise HTTPException(401, "The token is not valid. Make a new one in Settings, Active Directory, and install the script again.")
    raw = b""
    async for part in request.stream():
        raw += part
        if len(raw) > 8_000_000:
            raise HTTPException(413, "Too much in one push")
    try:
        body = json.loads(raw)
        if not isinstance(body, dict):
            raise ValueError("Not an object")
        return await people.ingest(body, request.client.host if request.client else "")
    except ValueError as e:
        raise HTTPException(400, str(e)[:200])


@app.post("/api/ad/token")
async def ad_token(u=Depends(admin)):
    """A new token, shown once. The one before it stops working."""
    tok = people.new_token()
    val = {**STATE.settings.get("ad", {}), "token_hash": people.token_hash(tok), "token_at": now().isoformat()}
    async with Session() as s:
        r = await s.get(Setting, "ad")
        if r:
            r.value = val
        else:
            s.add(Setting(key="ad", value=val))
        await s.commit()
    await audit(u, "ad.token", "new token for the domain controllers")
    await engine.load_config()
    return {"token": tok}


@app.delete("/api/ad/sources/{computer}")
async def ad_forget(computer: str, u=Depends(admin)):
    if people.SOURCES.pop(computer, None) is None:
        raise HTTPException(404, "Not in the list")
    await audit(u, "ad.forget", computer)
    return {"ok": True}


@app.get("/api/ad/status")
async def ad_status(u=Depends(admin)):
    return people.status()


@app.get("/api/people")
async def get_people(u=Depends(admin)):
    return await people.overview()


@app.get("/api/signins")
async def get_signins(host: str = "", q: str = "", kind: str = "", days: int = 1, u=Depends(admin)):
    if host:
        return await people.at_host(host)
    return await people.activity(days=min(max(days, 1), 365), q=q.strip()[:80], kind=kind[:12])


@app.get("/api/people/{pid:path}")
async def get_person(pid: str, days: int = 14, opened: int = 0, u=Depends(admin)):
    d = await people.person(pid, min(max(days, 1), 365))
    if d is None:
        raise HTTPException(404, "No such account, and no sign-in with that name")
    if opened:  # who looks at whom is on record too
        await audit(u, "people.view", d["name"])
    return d


@app.get("/api/zabbix/status")
async def zabbix_status(u=Depends(current_user)):
    Z, c = STATE.zabbix, STATE.settings.get("zabbix", {})
    return {**{k: v for k, v in Z.items() if k not in ("objects", "problems")}, "min_severity": c.get("min_severity"),
            "interval": c.get("interval"), "problems": len(Z["problems"]), "hosts": zabbix.mapping(), "map": c.get("map") or {}}


@app.post("/api/zabbix/test")
async def zabbix_test(body: dict, u=Depends(admin)):
    """Try what is in the form, before it is saved. The token stays masked unless it was retyped."""
    old = STATE.settings.get("zabbix", {})
    try:
        return await zabbix.test(zabbix.seal({**old, **body}, old))
    except zabbix.ZabbixError as e:
        return {"ok": False, "error": str(e)}


@app.put("/api/zabbix/map")
async def zabbix_map(body: dict, u=Depends(admin)):
    """Tie one Zabbix host to an object by hand. An empty target goes back to automatic."""
    host, target = str(body.get("host") or "").strip()[:200], str(body.get("target") or "").strip()[:200]
    known = {h["key"] for h in topo.TOPO.hosts} | set(topo.TOPO.devices)
    if not host or (target and target != "-" and target not in known):
        raise HTTPException(400, "Choose a device or a host of the network")
    async with Session() as s:
        r = await s.get(Setting, "zabbix")
        new = dict(r.value)
        new["map"] = {**(new.get("map") or {}), host: target}
        if not target:
            del new["map"][host]
        r.value = new
        await s.commit()
    await audit(u, "zabbix.map", f"{host} -> {target or 'automatic'}")
    await engine.load_config()
    zabbix.reload()
    return {"ok": True}


@app.get("/api/zabbix/object/{key:path}")
async def zabbix_object(key: str, u=Depends(current_user)):
    try:
        return await zabbix.detail(key)
    except zabbix.ZabbixError as e:
        return {"known": True, "error": str(e)}


@app.post("/api/zabbix/problems/{eventid}/ack")
async def zabbix_ack(eventid: str, body: dict = None, u=Depends(admin)):
    try:
        await zabbix.acknowledge(eventid, str((body or {}).get("note") or "").strip(), u.username)
    except zabbix.ZabbixError as e:
        raise HTTPException(400, str(e))
    await audit(u, "zabbix.ack", eventid)
    return {"ok": True}


SCENARIOS = {
    "bottleneck": "Veeam backup saturates the Ismailia A-SW01 downlink to FW01",
    "flap": "The Irsal MPLS link on the Ismailia U-SW01 keeps dropping (bad SFP)",
    "sdwan": "Packet loss on the Ballah MPLS transport",
    "backup": "A Veeam job fails at Ismailia",
    "loop": "A layer-2 loop at KAP",
    "zabbix_medium": "Zabbix: an Average risk on Port Said CE01",
    "zabbix_high": "Zabbix: a High risk on the Ismailia firewall",
    "zabbix_many": "Zabbix: five risks at once, one of them a Disaster",
    "clear": "Stop all scenarios",
}


@app.get("/api/demo/scenarios")
async def demo_scenarios(u=Depends(current_user)):
    return {"demo": config.DEMO_MODE, "scenarios": SCENARIOS}


@app.post("/api/demo/scenario/{name}")
async def demo_scenario(name: str, u=Depends(admin)):
    if not config.DEMO_MODE:
        raise HTTPException(400, "Only in demo mode")
    D, T = poller.Demo, topo.TOPO
    if name == "clear":
        D.flap.clear(); D.boost.clear(); D.errors.clear(); sdwan.DemoSdwan.bad.clear()
        zabbix.Demo.stop()
    elif name == "bottleneck":
        D.boost[("DC-ISMAILIA01-A-SW01", "G1/0/1")] = 9.6e8
        D.boost[("DC-ISMAILIA01-A-SW01", "G1/0/27")] = 9.3e8
    elif name == "flap":
        D.flap.add(("DC-ISMAILIA01-U-SW01", "G1/0/17"))
        D.errors[("DC-ISMAILIA01-U-SW01", "G1/0/17")] = 400
    elif name == "sdwan":
        sdwan.DemoSdwan.bad[("BR-BALLAH-CE01", "mpls")] = (6.0, 90.0)
    elif name in zabbix.Demo.RISKS:
        zabbix.Demo.start(name)
    elif name == "backup":
        logs.add_event("VEM-ISM01", "backup_fail", "Veeam Backup: Job 'VTS-Servers-Daily' finished with Failed. "
                       "Error: Failed to connect to the repository (timeout)", severity=3, code="EventID 190",
                       source="syslog", src="100.125.0.6")
    elif name == "loop":
        dev = next((n for n in T.devices if n.startswith("BR-KAP") and T.devices[n]["kind"] == "switch"), None)
        for i in range(5):
            logs.add_event(dev, "mac_flap", f"Host 00a0.c9{i}1.22{i}3 in vlan 102 is flapping between port Gi0/5 and port Gi0/7",
                           severity=4, code="%SW_MATM-4-MACFLAP_NOTIF", source="syslog")
    else:
        raise HTTPException(404, "Unknown scenario")
    await audit(u, "demo.scenario", name)
    return {"ok": True, "scenario": name, "what": SCENARIOS[name]}


# ---------------- demo controls ----------------
@app.post("/api/demo/fail/{name}")
async def demo_fail(name: str, u=Depends(admin)):
    if not config.DEMO_MODE:
        raise HTTPException(400, "Only in demo mode")
    if name not in topo.TOPO.devices:
        raise HTTPException(404)
    poller.Demo.failed.add(name)
    return {"ok": True}


@app.post("/api/demo/restore/{name}")
async def demo_restore(name: str, u=Depends(admin)):
    poller.Demo.failed.discard(name)
    poller.Demo.patched = {x for x in poller.Demo.patched if x[0] != name}
    return {"ok": True}


# ---------------- map ----------------
@app.get("/api/map/info")
async def map_info(u=Depends(current_user)):
    out = await basemap.info()
    async with Session() as s:
        r = await s.get(Setting, "map_sites")
    out["sites"] = r.value if r else {}
    return out


@app.get("/api/map/tiles/{layer}/{z}/{x}/{y}")
async def map_tile(layer: str, z: int, x: int, y: int, u=Depends(current_user)):
    got = await basemap.tile(layer, z, x, y)
    if not got:
        # short-lived, so a layer that comes back is picked up without a reload of the cache
        return Response(status_code=404, headers={"Cache-Control": "no-store"})
    return Response(got[0], media_type=got[1], headers={"Cache-Control": "private, max-age=604800", "X-Tile-Source": got[2]})


async def _save_site(key, value, u):
    async with Session() as s:
        r = await s.get(Setting, "map_sites")
        cur = dict(r.value) if r else {}
        if value is None:
            cur.pop(key, None)
        else:
            cur[key] = value
        if r:
            r.value = cur
        else:
            s.add(Setting(key="map_sites", value=cur))
        await s.commit()
    await audit(u, "map.site", f"{key}: {value['lat']}, {value['lon']}" if value else f"{key}: default position")
    return {"ok": True, "sites": cur}


@app.put("/api/map/sites/{key}")
async def map_site_put(key: str, body: dict, u=Depends(admin)):
    try:
        value = basemap.clean_site(key, body)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return await _save_site(key, value, u)


@app.delete("/api/map/sites/{key}")
async def map_site_delete(key: str, u=Depends(admin)):
    return await _save_site(key, None, u)


# ---------------- web ----------------
@app.get("/healthz")
async def healthz():
    return {"ok": True, "version": STATE.version}


# The 3D chart holds the whole network (IPs, ports, cables), so it is served only after login.
WEB3D = os.path.realpath(os.path.join(config.WEB_DIR, "..", "web3d"))


@functools.lru_cache(maxsize=1)
def build_id():
    """A short name for the scripts and styles of this version."""
    h = hashlib.sha256()
    for root in (os.path.realpath(config.WEB_DIR), WEB3D):
        for d, dirs, files in os.walk(root):
            dirs.sort()
            for f in sorted(files):
                if f.endswith((".js", ".css")):
                    with open(os.path.join(d, f), "rb") as fh:
                        h.update(f.encode() + fh.read())
    return h.hexdigest()[:10]


def page(path):
    """A start page, with the version in the address of every script and style it loads.

    Versions before 4.1 sent these files with no caching rule, and browsers kept them. After an
    upgrade such a browser ran the new page with the old scripts, which is an empty screen. An
    address it has never seen cannot come from its cache."""
    with open(path, encoding="utf-8") as f:
        html = f.read()
    html = re.sub(r'((?:src|href)="(?!https?:)[^"?]+\.(?:js|css))"', rf'\1?v={build_id()}"', html)
    return Response(html, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-cache"})


@app.get("/")
async def index():
    return page(os.path.join(config.WEB_DIR, "index.html"))


@app.get("/3d")
async def three_d_root():
    return RedirectResponse("/3d/")


@app.get("/3d/{path:path}")
async def three_d(path: str, request: Request):
    try:
        await current_user(request)
    except HTTPException:
        if path in ("", "index.html"):
            return RedirectResponse("/?next=3d")
        raise
    f = os.path.realpath(os.path.join(WEB3D, path or "index.html"))
    if not f.startswith(WEB3D + os.sep) or not os.path.isfile(f):
        raise HTTPException(404, "Not found")
    if f == os.path.join(WEB3D, "index.html"):
        return page(f)
    return FileResponse(f, headers={"Cache-Control": "no-cache"})


class Static(StaticFiles):
    """Pages and scripts are checked with the server on every load, so an upgrade never mixes old and new files."""

    def file_response(self, *args, **kw):
        r = super().file_response(*args, **kw)
        r.headers["Cache-Control"] = "no-cache"
        return r


app.mount("/static", Static(directory=config.WEB_DIR), name="static")
