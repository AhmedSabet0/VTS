"""First-run discovery: the design already knows every management IP, so nothing has to be typed.

The IP list and the port mapping carry the management address of every router, switch and
firewall, and `engine.load_config` already copies those addresses into `device_cfg`. What is
missing on a fresh install is the SNMP credential: without one, every device stays unmonitored
until somebody types 60 communities by hand.

So on first run this module reads the design, probes the management addresses for SNMP, and
fills in `device_cfg` for the devices that answered. Two rules it never breaks:

  * a device that already has an SNMP version or a community keeps it, even if the probe failed;
  * a device that did not answer is left exactly as it was, and is reported instead of guessed at.

Everything it found, what answered and what did not, ends up in `STATE.setup` and is served by
`GET /api/setup/status`.
"""

import asyncio
import ipaddress
import logging

from pysnmp.hlapi.v3arch.asyncio import CommunityData, ContextData, ObjectIdentity, ObjectType, UdpTransportTarget, get_cmd
from sqlalchemy import select

from . import config, crypto, poller, topo
from .db import DeviceCfg, Session, Setting
from .state import STATE, now

log = logging.getLogger("nettwin.discover")

OID_PROBE = ("1.3.6.1.2.1.1.1.0", "1.3.6.1.2.1.1.5.0")  # sysDescr, sysName
DEFAULTS = {"auto": True, "done": False, "communities": ["public"], "snmp_port": 161,
            "timeout": 1.0, "sweep_ranges": True, "max_range_hosts": 512}
SWEEP_BUDGET = 45  # seconds the range sweep may take before it reports what it has and stops

_lock = asyncio.Lock()
_task = None


def settings():
    cfg = dict(DEFAULTS)
    cfg.update(STATE.settings.get("setup") or {})
    if config.SETUP_COMMUNITIES:  # an install where "public" is not the community, set before first start
        cfg["communities"] = config.SETUP_COMMUNITIES
    if not config.AUTO_SETUP:
        cfg["auto"] = False
    if config.SETUP_SNMP_PORT != 161:
        cfg["snmp_port"] = config.SETUP_SNMP_PORT
    return cfg


def running():
    return _task is not None and not _task.done()


def status():
    cfg = settings()
    return {"running": running(), "auto": cfg["auto"], "done": bool(cfg.get("done")),
            "communities": len(cfg["communities"]), "sweep_ranges": cfg["sweep_ranges"],
            "report": STATE.setup or None}


async def first_run():
    """Runs once, a few seconds after start-up, so a fresh install monitors itself."""
    cfg = settings()
    if config.DEMO_MODE or not cfg["auto"] or cfg.get("done"):
        return
    await asyncio.sleep(12)  # let the first ping and SNMP pass land
    if running():
        return
    log.info("first-run discovery: probing the management addresses in the design")
    try:
        rep = await run(trigger="startup")
    except Exception as e:
        log.exception("first-run discovery failed")
        STATE.setup = {"running": False, "trigger": "startup", "error": str(e)[:300],
                       "finished": now().isoformat(), "phase": "failed",
                       "summary": "Discovery failed: " + str(e)[:200]}
        return
    log.info("first-run discovery: %d credentials filled, %d addresses did not answer",
             len(rep.get("written") or []), len(rep.get("no_answer") or []))
    await _save_done()


async def _save_done():
    async with Session() as s:
        r = await s.get(Setting, "setup")
        val = dict(r.value or {}) if r else dict(DEFAULTS)
        val["done"] = True
        if r:
            r.value = val
        else:
            s.add(Setting(key="setup", value=val))
        await s.commit()
    STATE.settings["setup"] = val


# --------------------------------------------------------------------------- targets
def design_targets():
    """(poll group, ip, [device names]) from the design, one entry per management address.

    A stack or an HA pair answers on one address, so it is one target, exactly as the poller
    treats it.
    """
    T = topo.TOPO
    by_ip = {}
    for gid, members in T.poll_groups.items():
        ip = None
        for m in members:
            ip = ip or (STATE.cfg.get(m, {}) or {}).get("ip") or (T.devices.get(m) or {}).get("ip")
        if not ip:
            continue
        # two groups on one address (a stack, an HA pair, or a device listed twice) are one target
        by_ip.setdefault(ip, {"group": gid, "ip": ip, "devices": []})["devices"].extend(members)
    return list(by_ip.values())


def range_candidates(known, limit):
    """Addresses in the management /24s of the design that the design does not name."""
    nets = {}
    for ip in known:
        try:
            net = ipaddress.ip_network(str(ip) + "/24", strict=False)
        except ValueError:
            continue
        nets[str(net)] = net
    out = []
    for net in nets.values():
        for host in net.hosts():
            a = str(host)
            if a in known:
                continue
            out.append(a)
            if len(out) >= limit:
                return out
    return out


# --------------------------------------------------------------------------- probes
async def icmp_alive(ips, timeout=1.0):
    """Reachability by ICMP: {ip: alive}, or None when this process may not open the socket.

    icmplib raises its own SocketPermissionError (not a PermissionError), so the catch is broad:
    a discovery run must never die because it could not ping.
    """
    if not ips:
        return {}
    from icmplib import async_multiping
    for privileged in (True, False):
        try:
            res = await async_multiping(list(ips), count=1, timeout=timeout, concurrent_tasks=64,
                                        privileged=privileged)
            return {h.address: h.is_alive for h in res}
        except Exception:
            continue
    return None


async def snmp_probe(ip, communities, port=161, timeout=1.0):
    """One v2c read of sysDescr + sysName. Returns the community that worked, or the error."""
    err_txt = None
    for community in communities:
        try:
            target = await UdpTransportTarget.create((ip, port), timeout=timeout, retries=0)
            err, status_, _, binds = await get_cmd(
                poller.snmp_engine(), CommunityData(community, mpModel=1), target, ContextData(),
                *[ObjectType(ObjectIdentity(o)) for o in OID_PROBE])
            if err or status_:
                err_txt = str(err or status_.prettyPrint())
                continue
            vals = [vb[1].prettyPrint() for vb in binds]
            return {"ok": True, "community": community, "sysdescr": vals[0][:160], "sysname": vals[1][:80]}
        except Exception as e:  # timeout, unreachable, bad packet
            err_txt = str(e)[:160]
    return {"ok": False, "error": err_txt or "no answer"}


# --------------------------------------------------------------------------- the run
async def run(trigger="manual"):
    global _task
    if _lock.locked():
        return STATE.setup or {"running": True}
    _task = asyncio.current_task()
    async with _lock:
        cfg = settings()
        started = now()
        STATE.setup = {"running": True, "trigger": trigger, "started": started.isoformat(),
                       "demo": config.DEMO_MODE, "phase": "reading the design"}
        T = topo.TOPO
        targets = design_targets()
        known = {t["ip"] for t in targets}
        rep = {"running": True, "trigger": trigger, "started": started.isoformat(), "demo": config.DEMO_MODE,
               "design_devices": len(T.devices), "design_addresses": len(targets),
               "communities_tried": len(cfg["communities"]), "snmp_port": cfg["snmp_port"],
               "answered": [], "written": [], "kept": [], "no_answer": [], "unknown": [], "notes": []}
        if config.DEMO_MODE:
            rep.update(running=False, finished=now().isoformat(), phase="done",
                       summary="Demo mode: nothing was probed. Set DEMO_MODE=0 to discover the real network.")
            rep["notes"].append("DEMO_MODE=1 is on, so discovery did nothing. A real install runs it once at start-up.")
            STATE.setup = rep
            return rep

        # 1. SNMP on every address the design names
        rep["phase"] = "probing %d management addresses" % len(targets)
        STATE.setup = dict(rep)
        sem = asyncio.Semaphore(24)

        async def one(t):
            async with sem:
                return t, await snmp_probe(t["ip"], cfg["communities"], cfg["snmp_port"], cfg["timeout"])

        results = await asyncio.gather(*(one(t) for t in targets))
        answered = {t["ip"] for t, r in results if r["ok"]}
        for t, r in results:
            if r["ok"]:
                rep["answered"].append({"ip": t["ip"], "devices": t["devices"], "sysname": r["sysname"],
                                      "sysdescr": r["sysdescr"], "community": r["community"]})
            else:
                rep["no_answer"].append({"ip": t["ip"], "devices": t["devices"], "error": r["error"]})

        # 2. the management /24s, for what the design does not name (a site with no IP list entry).
        #    Budgeted: a sweep that runs long reports what it has instead of stalling the run.
        if cfg["sweep_ranges"]:
            cand = range_candidates(known, int(cfg["max_range_hosts"]))
            rep["phase"] = "sweeping %d addresses the design does not name" % len(cand)
            STATE.setup = dict(rep)
            try:
                alive = await asyncio.wait_for(icmp_alive(cand), SWEEP_BUDGET)
            except asyncio.TimeoutError:
                alive = {}
                rep["notes"].append("The range sweep hit its %d s budget; only the addresses in the design were "
                                    "probed this time." % SWEEP_BUDGET)
            if alive is None:
                rep["notes"].append("The range sweep needs ICMP, and this process could not open a raw socket "
                                    "(the container needs NET_RAW and root, as docker-compose.yml gives it). "
                                    "Only the addresses in the design were probed.")
            elif not alive:
                rep["notes"].append("The range sweep got no ICMP answer from any address in the management /24s.")
            else:
                up = [ip for ip, ok in alive.items() if ok]
                rep["range_swept"] = len(cand)
                rep["range_answered_icmp"] = len(up)
                async def one_ip(ip):
                    async with sem:
                        return ip, await snmp_probe(ip, cfg["communities"], cfg["snmp_port"], cfg["timeout"])
                try:
                    found = await asyncio.wait_for(asyncio.gather(*(one_ip(ip) for ip in up)), SWEEP_BUDGET * 3)
                except asyncio.TimeoutError:
                    found = []
                    rep["notes"].append("The sweep answered on %d addresses but SNMP probing them ran past its budget."
                                        % len(up))
                for ip, r in found:
                    if r["ok"]:
                        rep["unknown"].append({"ip": ip, "sysname": r["sysname"], "sysdescr": r["sysdescr"]})
        else:
            rep["notes"].append("The range sweep is off; only the addresses in the design were probed.")

        # 3. write what is missing, never over what is there
        try:
            await _apply(rep)
        except Exception as e:
            log.exception("writing the discovery result")
            rep["error"] = str(e)[:300]

        rep["running"] = False
        rep["finished"] = now().isoformat()
        rep["phase"] = "done"
        rep["summary"] = (
            f"{len(rep['answered'])} of {rep['design_addresses']} management addresses answered SNMP; "
            f"{len(rep['written'])} device credentials filled, {len(rep['kept'])} left as they were, "
            f"{len(rep['no_answer'])} did not answer, {len(rep['unknown'])} unknown devices found.")
        STATE.setup = rep
        return rep


async def _apply(rep):
    """Fill device_cfg for what answered. Nothing that is already configured is touched."""
    async with Session() as s:
        rows = {r.name: r for r in (await s.execute(select(DeviceCfg))).scalars()}
        for item in rep["answered"]:
            for name in item["devices"]:
                r = rows.get(name)
                if r is None:
                    rep["kept"].append({"device": name, "reason": "not in device_cfg"})
                    continue
                if (r.snmp_version or "").strip() or r.community or r.v3_user:
                    rep["kept"].append({"device": name, "reason": "SNMP was already configured"})
                    continue
                r.snmp_version = "2c"
                r.community = crypto.enc(item["community"])
                if not r.ip:
                    r.ip = item["ip"]
                if not r.enabled and r.ip:
                    r.enabled = True  # it answered, so it is there to monitor
                rep["written"].append({"device": name, "ip": r.ip, "community": item["community"]})
        await s.commit()
    if rep.get("written"):
        from . import engine
        await engine.load_config()  # the poller reads STATE.cfg, so this is what makes it start
        engine.schedule_evaluate(0.5)
