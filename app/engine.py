"""Polling loops, problem detection, root-cause suppression, incidents with cable plans, retention."""

import asyncio
import datetime as dt
import logging

from sqlalchemy import delete, func, select

from . import alerts, config, poller, topo, zabbix
from .db import DeviceCfg, HostCfg, Incident, Problem, Sample, Session, Setting, Trend
from .state import DEFAULT_SETTINGS, SEVERITIES, STATE, now

log = logging.getLogger("nettwin.engine")
OPEN = {}          # problem key -> Problem id
_pending_samples = []
_lock = asyncio.Lock()


def th(k):
    return STATE.settings.get("thresholds", {}).get(k, DEFAULT_SETTINGS["thresholds"][k])


# ---------------- configuration ----------------
async def load_config():
    T = topo.TOPO
    async with Session() as s:
        rows = {r.name: r for r in (await s.execute(select(DeviceCfg))).scalars()}
        for name, d in T.devices.items():
            if name not in rows:
                r = DeviceCfg(name=name, ip=d.get("ip"), enabled=bool(d.get("ip")), port_overrides={})
                s.add(r)
                rows[name] = r
        hrows = {r.key: r for r in (await s.execute(select(HostCfg))).scalars()}
        for h in T.hosts:
            if h["key"] not in hrows:
                r = HostCfg(key=h["key"], ping=bool(h["ip"]))
                s.add(r)
                hrows[h["key"]] = r
        sets = {r.key: r.value for r in (await s.execute(select(Setting))).scalars()}
        for k, v in DEFAULT_SETTINGS.items():
            if k not in sets:
                s.add(Setting(key=k, value=v))
                sets[k] = v
            else:  # add keys introduced by newer versions
                merged = dict(v)
                for kk, vv in sets[k].items():
                    merged[kk] = vv
                sets[k] = merged
        await s.commit()
        STATE.cfg = {}
        for name, r in rows.items():
            c = {"ip": r.ip, "enabled": r.enabled, "maintenance": r.maintenance,
                 "overrides": r.port_overrides or {}}
            c.update(poller.snmp_cfg_plain(r))
            STATE.cfg[name] = c
        STATE.host_cfg = {k: r.ping for k, r in hrows.items()}
        STATE.settings = sets
        for p in (await s.execute(select(Problem).where(Problem.ended.is_(None)))).scalars():
            OPEN[p.key] = p.id
    STATE.bump()


def group_ip(gid):
    """Management IP for a poll group: the first member with a configured IP."""
    for name in topo.TOPO.poll_groups[gid]:
        c = STATE.cfg.get(name, {})
        if c.get("enabled") and c.get("ip"):
            return c["ip"]
    return None


# ---------------- loops ----------------
async def ping_loop():
    while True:
        t0 = asyncio.get_event_loop().time()
        try:
            await ping_devices()
            await evaluate()
        except Exception:  # keep the loop alive whatever happens
            log.exception("ping loop")
        await asyncio.sleep(max(1, config.PING_INTERVAL - (asyncio.get_event_loop().time() - t0)))


async def ping_devices():
    T = topo.TOPO
    targets = {gid: group_ip(gid) for gid in T.poll_groups}
    if config.DEMO_MODE:
        res = {}
        for gid, ip in targets.items():
            if ip:
                res[ip] = poller.Demo.ping(T.poll_groups[gid])
    else:
        res = await poller.ping_many({ip for ip in targets.values() if ip})
    for gid, ip in targets.items():
        g = STATE.groups.setdefault(gid, {})
        if not ip:
            for n in T.poll_groups[gid]:
                STATE.devices[n]["status"] = "unmonitored"
            continue
        alive, rtt, loss = res.get(ip, (False, None, 100.0))
        by = None
        if not alive:  # no route from here is not the same as down: Zabbix may be able to reach it
            seen = zabbix.vouches(T.poll_groups[gid])
            if seen:
                alive, (rtt, loss), by = True, seen, "zabbix"
        # own: this server itself reached it last. What it never reached, it cannot call down
        # while the one that does is silent.
        g["own"] = by is None if alive else g.get("own", False)
        if not alive and not g["own"] and zabbix.blind():
            for n in T.poll_groups[gid]:
                STATE.devices[n].update(rtt=None, loss=None, ping_ok=None, ping_by=None)
            continue
        g["fails"] = 0 if alive else g.get("fails", 0) + 1
        loss = (loss or 0) * 100 if (loss or 0) <= 1 else loss  # once per group, not once per member
        for n in T.poll_groups[gid]:
            ds = STATE.devices[n]
            ds["rtt"], ds["loss"], ds["ping_ok"], ds["ping_by"] = rtt, loss, alive, by
            ds["fails"] = g["fails"]
            if alive:
                ds["last_seen"] = now()
            _pending_samples.append((n, "rtt", rtt if alive else None))
            _pending_samples.append((n, "loss", loss))


async def host_loop():
    await asyncio.sleep(5)
    while True:
        try:
            T = topo.TOPO
            keys = [h for h in T.hosts if h["ip"] and STATE.host_cfg.get(h["key"], True)]
            if config.DEMO_MODE:
                res = {h["ip"]: (demo_host_alive(h), 1.2, 0.0) for h in keys}
            else:
                res = await poller.ping_many({h["ip"] for h in keys}, count=2, timeout=1.5)
            for h in T.hosts:
                hs = STATE.hosts[h["key"]]
                if not h["ip"] or not STATE.host_cfg.get(h["key"], True):
                    hs["status"] = "unmonitored"
                    continue
                alive, rtt, loss = res.get(h["ip"], (False, None, 100.0))
                seen = None if alive else zabbix.vouches([h["key"]])
                if seen:
                    alive, (rtt, loss) = True, seen
                hs["own"] = not seen if alive else hs.get("own", False)
                if not alive and not hs["own"] and zabbix.blind():
                    hs["status"], hs["rtt"] = "unknown", None
                    continue
                hs["fails"] = 0 if alive else hs.get("fails", 0) + 1
                hs["rtt"] = rtt
                if alive:
                    hs["status"] = "up"
                    hs["last_seen"] = now()
                elif hs["fails"] >= th("host_ping_fails"):
                    hs["status"] = "down"
            await evaluate()
        except Exception:
            log.exception("host loop")
        await asyncio.sleep(config.HOST_PING_INTERVAL)


def demo_host_alive(h):
    T = topo.TOPO
    for c in h["conns"]:
        p = T.port_index.get((c["dev"], c["port"]), {})
        if p.get("st") == "Active" and STATE.devices[c["dev"]].get("status") not in ("down", "unreachable") \
                and c["dev"] not in poller.Demo.failed:
            return True
    for inc in INCIDENT_CACHE.values():
        for st in inc["plan"]["steps"]:
            if st["peer"] == h["name"] and (st["to_dev"], st["to_port"]) in poller.Demo.patched:
                return True
    return False


async def snmp_loop():
    await asyncio.sleep(3)
    while True:
        t0 = asyncio.get_event_loop().time()
        try:
            await snmp_all()
            await evaluate()
        except Exception:
            log.exception("snmp loop")
        await asyncio.sleep(max(5, config.SNMP_INTERVAL - (asyncio.get_event_loop().time() - t0)))


async def snmp_one(gid, sem):
    T = topo.TOPO
    members = T.poll_groups[gid]
    first = STATE.cfg.get(members[0], {})
    ip = group_ip(gid)
    cfg = next((STATE.cfg[m] for m in members if STATE.cfg.get(m, {}).get("snmp_version")), first)
    overrides = {m: STATE.cfg.get(m, {}).get("overrides", {}) for m in members}
    if config.DEMO_MODE:
        if ip and all(m in poller.Demo.failed for m in members):
            poller.snmp_failed(members, "No response (demo)")
            return
        if ip:
            scal, tables = poller.Demo.snmp(gid, members)
            poller.apply_snmp(gid, members, scal, tables, overrides)
        return
    if not ip or not cfg.get("snmp_version") or not STATE.devices[members[0]].get("ping_ok", True):
        return
    async with sem:
        try:
            scal, tables = await poller.snmp_fetch(ip, cfg)
            poller.apply_snmp(gid, members, scal, tables, overrides)
        except Exception as e:  # timeout, auth error ...
            poller.snmp_failed(members, e)


async def snmp_all():
    sem = asyncio.Semaphore(16)
    await asyncio.gather(*(snmp_one(gid, sem) for gid in topo.TOPO.poll_groups))
    for name, ds in STATE.devices.items():
        if ds.get("snmp_ok"):
            if ds.get("cpu") is not None:
                _pending_samples.append((name, "cpu", ds["cpu"]))
            if ds.get("mem") is not None:
                _pending_samples.append((name, "mem", ds["mem"]))
            for pname, p in ds.get("ports", {}).items():
                if "in_bps" in p:
                    _pending_samples.append((f"{name}|{pname}", "in_bps", p["in_bps"]))
                    _pending_samples.append((f"{name}|{pname}", "out_bps", p["out_bps"]))


# ---------------- evaluation ----------------
INCIDENT_CACHE = {}   # device -> plan + steps of the open incident (fast access for the UI and demo)


def _sev_for_down(d):
    if d["kind"] in ("router", "fw") or "-U-SW" in d["name"]:
        return "Disaster"
    return "High"


async def evaluate():
    async with _lock:
        await _evaluate()
        await flush_samples()


_eval_task = None
_eval_dirty = False


def schedule_evaluate(delay=0.2):
    """Re-evaluate soon, because an event changed something in STATE.

    Events arrive in bursts (a flapping link, a switch losing eight ports at once), so the
    calls are coalesced: one pending evaluation, and if more events land while it runs, one
    more afterwards. That keeps a burst at two passes instead of one per event.
    """
    global _eval_task, _eval_dirty
    if _eval_task is not None and not _eval_task.done():
        _eval_dirty = True
        return _eval_task

    async def _run():
        global _eval_task, _eval_dirty
        try:
            await asyncio.sleep(delay)
            _eval_dirty = False
            await evaluate()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("evaluation after an event")
        finally:
            _eval_task = None
            if _eval_dirty:
                schedule_evaluate(delay)

    _eval_dirty = False
    _eval_task = asyncio.create_task(_run())
    return _eval_task


async def _evaluate():
    T = topo.TOPO
    want = {}   # key -> (obj, site, severity, title, suppressed_by)
    down, skip = set(), set()
    for name, d in T.devices.items():
        ds = STATE.devices[name]
        c = STATE.cfg.get(name, {})
        if not c.get("enabled") or not c.get("ip"):
            ds["status"] = "unmonitored"
            skip.add(name)
            continue
        if ds.get("ping_ok") is None and not ds.get("snmp_ok"):
            ds["status"] = "unknown"
            skip.add(name)
            continue
        dead = (ds.get("fails", 0) >= th("ping_fails")) or ds.get("member_down")
        if dead:
            down.add(name)
    causes = T.causes(down)
    for name, d in T.devices.items():
        ds = STATE.devices[name]
        c = STATE.cfg.get(name, {})
        if name in skip:
            continue
        if name in down:
            cause = causes.get(name)
            ds["status"] = "unreachable" if cause else "down"
            ds["cause"] = cause
            want[f"dev_down:{name}"] = (name, d["site"], _sev_for_down(d),
                                        f"{name} is down" if not cause else f"{name} is unreachable (behind {cause})",
                                        cause)
            continue
        ds["status"] = "up"
        ds["cause"] = None
        if ds.get("rtt") is not None and ds["rtt"] > th("latency_ms"):
            want[f"latency:{name}"] = (name, d["site"], "Warning", f"High latency on {name}: {ds['rtt']:.0f} ms", None)
        if ds.get("loss") and ds["loss"] >= th("loss_pct"):
            want[f"loss:{name}"] = (name, d["site"], "Average", f"Packet loss on {name}", None)
        if c.get("snmp_version") and ds.get("snmp_ok") is False:
            want[f"snmp:{name}"] = (name, d["site"], "Warning", f"No SNMP data from {name} (answers ping)", None)
        if ds.get("snmp_ok"):
            if ds.get("cpu") is not None and ds["cpu"] >= th("cpu_pct"):
                want[f"cpu:{name}"] = (name, d["site"], "Average", f"High CPU on {name}: {ds['cpu']:.0f}%", None)
            if ds.get("mem") is not None and ds["mem"] >= th("mem_pct"):
                want[f"mem:{name}"] = (name, d["site"], "Average", f"High memory on {name}: {ds['mem']:.0f}%", None)
            if ds.get("restarted"):
                ds["restart_seen"] = now()
            if ds.get("restart_seen") and (now() - ds["restart_seen"]).total_seconds() < 900:
                want[f"restart:{name}"] = (name, d["site"], "Warning", f"{name} restarted", None)
            if d["kind"] == "fw" and ds.get("ha_sync") is False:
                want[f"ha_sync:{name}"] = (name, d["site"], "High", f"HA out of sync on {name}", None)
            for p in d["ports"]:
                ps = ds.get("ports", {}).get(p["p"]) or {}
                if not ps.get("matched"):
                    continue
                st = p.get("st")
                peer = p.get("dst")
                peer_down = peer in down
                obj = f"{name}|{p['p']}"
                if st == "Active" and peer:
                    if ps["admin"] == "down":
                        want[f"port_shut:{obj}"] = (obj, d["site"], "Warning",
                                                    f"{name} {p['p']} to {peer} is shut down", None)
                    elif ps["oper"] == "down":
                        moved = _port_moved(name, p["p"])
                        sev = "High" if peer in T.devices else "Average"
                        want[f"port_down:{obj}"] = (obj, d["site"], sev,
                                                    f"{name} {p['p']} to {peer} {p.get('dp') or ''} is down".strip(),
                                                    peer if peer_down else (moved or None))
                    if ps.get("util") is not None and ps["util"] >= th("util_pct"):
                        want[f"util:{obj}"] = (obj, d["site"], "Warning",
                                               f"{name} {p['p']} at {ps['util']:.0f}% of link speed", None)
                    if ps.get("err_rate") and ps["err_rate"] >= th("err_per_min"):
                        want[f"errors:{obj}"] = (obj, d["site"], "Warning",
                                                 f"Errors on {name} {p['p']}: {ps['err_rate']:.0f}/min", None)
                elif st in ("Spare",) and ps["oper"] == "up":
                    want[f"spare_up:{obj}"] = (obj, d["site"], "Info", f"Spare port {name} {p['p']} has a link", None)
    for h in T.hosts:
        hs = STATE.hosts[h["key"]]
        if hs.get("status") != "down":
            continue
        conn_dead = [c["dev"] for c in h["conns"] if c["dev"] in down]
        sup = conn_dead[0] if conn_dead and len(conn_dead) == len(h["conns"]) else None
        if sup and causes.get(sup):
            sup = causes[sup]
        want[f"host_down:{h['key']}"] = (h["name"], h["site"], "Warning",
                                         f"Host {h['name']} ({h['ip']}) is not answering", sup)
    await _sync_problems(want)
    await _sync_incidents(down, causes)
    STATE.bump()


def _port_moved(dev, port):
    """A port that is down because its cable was moved to the backup port during an incident."""
    for inc in INCIDENT_CACHE.values():
        for st, s in zip(inc["plan"]["steps"], inc["steps"]):
            if st["from_dev"] == dev and st["from_port"] == port and s["state"] in ("moved", "verified"):
                return f"moved to {st['to_dev']} {st['to_port']}"
    return None


async def _sync_problems(want):
    async with Session() as s:
        new, gone = [], []
        for key, (obj, site, sev, title, sup) in want.items():
            pid = OPEN.get(key)
            if pid is None:
                p = Problem(key=key, obj=obj, site=site, severity=sev, title=title, suppressed_by=sup)
                s.add(p)
                await s.flush()
                OPEN[key] = p.id
                new.append(p)
            else:
                p = await s.get(Problem, pid)
                if p and (p.suppressed_by != sup or p.title != title):
                    p.suppressed_by = sup
                    p.title = title
        for key in [k for k in OPEN if k not in want]:
            p = await s.get(Problem, OPEN.pop(key))
            if p and p.ended is None:
                p.ended = now()
                gone.append(p)
        await s.commit()
    for p in new:
        if _alertable(p):
            asyncio.create_task(alerts.send_problem(p, opened=True))
    for p in gone:
        if _alertable(p):
            asyncio.create_task(alerts.send_problem(p, opened=False))


def _alertable(p):
    if p.suppressed_by:
        return False
    dev = p.obj.split("|")[0]
    if STATE.cfg.get(dev, {}).get("maintenance"):
        return False
    minsev = STATE.settings.get("alerts", {}).get("min_severity", "Average")
    return SEVERITIES.index(p.severity) >= SEVERITIES.index(minsev)


async def _sync_incidents(down, causes):
    T = topo.TOPO
    roots = {n for n in down if not causes.get(n) and T.devices[n]["kind"] in ("switch", "router", "fw")}
    async with Session() as s:
        open_inc = {i.device: i for i in (await s.execute(
            select(Incident).where(Incident.status == "open", Incident.drill.is_(False)))).scalars()}
        for name in roots:
            if name in open_inc or STATE.cfg.get(name, {}).get("maintenance"):
                continue
            plan = T.plan(name)
            inc = Incident(device=name, site=T.devices[name]["site"], plan=plan,
                           steps=[{"state": "pending"} for _ in plan["steps"]],
                           log=[{"ts": now().isoformat(), "text": f"{name} stopped answering"}])
            s.add(inc)
            await s.flush()
            open_inc[name] = inc
            asyncio.create_task(alerts.send_incident(inc, T))
        for name, inc in list(open_inc.items()):
            steps = [dict(x) for x in inc.steps]
            changed = False
            for st, x in zip(inc.plan["steps"], steps):
                ps = STATE.devices.get(st["to_dev"], {}).get("ports", {}).get(st["to_port"], {})
                if x["state"] != "verified" and ps.get("oper") == "up":
                    x["state"] = "verified"
                    x["verified_at"] = now().isoformat()
                    inc.log = inc.log + [{"ts": now().isoformat(),
                                          "text": f"Link up on {st['to_dev']} {st['to_port']} (cable {st.get('label') or ''})"}]
                    changed = True
            if changed:
                inc.steps = steps
            if name not in down:
                inc.status = "recovered"
                inc.ended = now()
                moved_any = any(x.get("state") in ("moved", "verified") for x in inc.steps)
                inc.log = inc.log + [{"ts": now().isoformat(), "text": f"{name} is answering again" + (
                    ". Cables on the backup ports can stay there, or go back in a maintenance window." if moved_any else "")}]
                open_inc.pop(name)
        await s.commit()
        INCIDENT_CACHE.clear()
        for name, inc in open_inc.items():
            INCIDENT_CACHE[name] = {"id": inc.id, "plan": inc.plan, "steps": inc.steps}


# ---------------- samples & retention ----------------
async def flush_samples():
    global _pending_samples
    if not _pending_samples:
        return
    batch, _pending_samples = _pending_samples, []
    ts = now()
    async with Session() as s:
        s.add_all([Sample(ts=ts, obj=o, metric=m, value=float(v)) for o, m, v in batch if v is not None])
        await s.commit()


async def retention_loop():
    while True:
        await asyncio.sleep(3600)
        try:
            await rollup()
        except Exception:
            log.exception("retention")


async def rollup():
    keep = STATE.settings.get("keep", DEFAULT_SETTINGS["keep"])
    hour = now().replace(minute=0, second=0, microsecond=0)
    start = hour - dt.timedelta(hours=1)
    async with Session() as s:
        rows = (await s.execute(
            select(Sample.obj, Sample.metric, func.min(Sample.value), func.avg(Sample.value), func.max(Sample.value))
            .where(Sample.ts >= start, Sample.ts < hour).group_by(Sample.obj, Sample.metric))).all()
        exists = (await s.execute(select(func.count()).select_from(Trend).where(Trend.hour == start))).scalar()
        if not exists:
            s.add_all([Trend(hour=start, obj=o, metric=m, vmin=a, vavg=b, vmax=c) for o, m, a, b, c in rows])
        await s.execute(delete(Sample).where(Sample.ts < now() - dt.timedelta(days=keep["history_days"])))
        await s.execute(delete(Trend).where(Trend.hour < now() - dt.timedelta(days=keep["trend_days"])))
        from . import people
        from .db import Finding, LogEvent
        await people.purge(s)
        await s.execute(delete(LogEvent).where(LogEvent.ts < now() - dt.timedelta(days=keep.get("log_days", 30))))
        await s.execute(delete(Finding).where(Finding.ended < now() - dt.timedelta(days=max(90, keep.get("log_days", 30)))))
        await s.commit()
