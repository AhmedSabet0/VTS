"""ICMP and SNMP polling. Fills app.state.STATE; the engine turns that into problems."""

import asyncio
import logging
import random
import time

from icmplib import async_multiping
from pysnmp.hlapi.v3arch.asyncio import (
    CommunityData, ContextData, ObjectIdentity, ObjectType, SnmpEngine, UdpTransportTarget, UsmUserData,
    bulk_walk_cmd, get_cmd, usmAesCfb128Protocol, usmAesCfb256Protocol, usmDESPrivProtocol,
    usmHMAC192SHA256AuthProtocol, usmHMACMD5AuthProtocol, usmHMACSHAAuthProtocol, usmNoAuthProtocol,
    usmNoPrivProtocol,
)

from . import config, crypto, topo
from .state import STATE, now

log = logging.getLogger("nettwin.poller")

OID = {
    "sysDescr": "1.3.6.1.2.1.1.1.0",
    "sysUpTime": "1.3.6.1.2.1.1.3.0",
    "sysName": "1.3.6.1.2.1.1.5.0",
    "fgCpu": "1.3.6.1.4.1.12356.101.4.1.3.0",
    "fgMem": "1.3.6.1.4.1.12356.101.4.1.4.0",
    "sbCpu": "1.3.6.1.4.1.9.6.1.101.1.9.0",  # Cisco SB / Catalyst 1300, last 5 min
}
WALK = {
    "ifName": "1.3.6.1.2.1.31.1.1.1.1",
    "ifAdmin": "1.3.6.1.2.1.2.2.1.7",
    "ifOper": "1.3.6.1.2.1.2.2.1.8",
    "ifIn": "1.3.6.1.2.1.31.1.1.1.6",
    "ifOut": "1.3.6.1.2.1.31.1.1.1.10",
    "ifInErr": "1.3.6.1.2.1.2.2.1.14",
    "ifOutErr": "1.3.6.1.2.1.2.2.1.20",
    "ifSpeed": "1.3.6.1.2.1.31.1.1.1.15",
    "ciscoCpu": "1.3.6.1.4.1.9.9.109.1.1.1.1.8",
    "ciscoMemUsed": "1.3.6.1.4.1.9.9.109.1.1.1.1.12",
    "ciscoMemFree": "1.3.6.1.4.1.9.9.109.1.1.1.1.13",
    "stackNum": "1.3.6.1.4.1.9.9.500.1.2.1.1.1",
    "stackState": "1.3.6.1.4.1.9.9.500.1.2.1.1.6",
    "fgHaHost": "1.3.6.1.4.1.12356.101.13.2.1.1.11",
    "fgHaSync": "1.3.6.1.4.1.12356.101.13.2.1.1.12",
}
OPTIONAL_WALKS = ("ciscoCpu", "ciscoMemUsed", "ciscoMemFree", "stackNum", "stackState", "fgHaHost", "fgHaSync")
AUTH = {"MD5": usmHMACMD5AuthProtocol, "SHA": usmHMACSHAAuthProtocol, "SHA256": usmHMAC192SHA256AuthProtocol}
PRIV = {"DES": usmDESPrivProtocol, "AES": usmAesCfb128Protocol, "AES256": usmAesCfb256Protocol}

_engine = None


def snmp_engine():
    global _engine
    if _engine is None:
        _engine = SnmpEngine()
    return _engine


def auth_data(cfg):
    if cfg["snmp_version"] == "2c":
        return CommunityData(cfg["community"] or "public", mpModel=1)
    level = cfg.get("v3_level") or "authPriv"
    auth = AUTH.get(cfg.get("v3_auth_proto") or "SHA", usmHMACSHAAuthProtocol) if level != "noAuthNoPriv" else usmNoAuthProtocol
    priv = PRIV.get(cfg.get("v3_priv_proto") or "AES", usmAesCfb128Protocol) if level == "authPriv" else usmNoPrivProtocol
    return UsmUserData(cfg["v3_user"] or "", authKey=cfg.get("v3_auth_key") if level != "noAuthNoPriv" else None,
                       privKey=cfg.get("v3_priv_key") if level == "authPriv" else None,
                       authProtocol=auth, privProtocol=priv)


async def snmp_fetch(ip, cfg, timeout=2.0, retries=1, port=161):
    """One full read of a device. Returns dict or raises."""
    eng = snmp_engine()
    auth = auth_data(cfg)
    target = await UdpTransportTarget.create((ip, port), timeout=timeout, retries=retries)
    ctx = ContextData()
    err, status, _, binds = await get_cmd(eng, auth, target, ctx, *[ObjectType(ObjectIdentity(o)) for o in OID.values()])
    if err:
        raise RuntimeError(str(err))
    if status:
        raise RuntimeError(status.prettyPrint())
    scal = {}
    for (k, _), vb in zip(OID.items(), binds):
        v = vb[1]
        if v.__class__.__name__ in ("NoSuchObject", "NoSuchInstance", "EndOfMibView"):
            continue
        scal[k] = v.prettyPrint() if k in ("sysDescr", "sysName") else int(v)
    tables = {}
    for k, base in WALK.items():
        rows = {}
        async for err, status, _, binds in bulk_walk_cmd(eng, auth, target, ctx, 0, 30,
                                                         ObjectType(ObjectIdentity(base)), lexicographicMode=False):
            if err or status:
                if k in OPTIONAL_WALKS:
                    break
                raise RuntimeError(str(err or status.prettyPrint()))
            for name, val in binds:
                oid = str(name)
                if not oid.startswith(base + "."):
                    continue
                idx = oid[len(base) + 1:]
                rows[idx] = val.prettyPrint() if k in ("ifName", "fgHaHost") else int(val)
        tables[k] = rows
    return scal, tables


def snmp_cfg_plain(row):
    return {
        "snmp_version": row.snmp_version,
        "community": crypto.dec(row.community),
        "v3_user": row.v3_user,
        "v3_level": row.v3_level,
        "v3_auth_proto": row.v3_auth_proto,
        "v3_auth_key": crypto.dec(row.v3_auth_key),
        "v3_priv_proto": row.v3_priv_proto,
        "v3_priv_key": crypto.dec(row.v3_priv_key),
    }


def silent_members(members, scal):
    """The firewalls of an HA pair whose ports this read says nothing about.

    The pair answers on one address with the ports of the active unit. Both units have a Port13, and
    the two go to different switches, so the reading of one must not be taken for the other: a port of
    the second unit was reported down when the switch of the first one failed."""
    T = topo.TOPO
    if len(members) < 2 or T.devices[members[0]]["kind"] != "fw":
        return set()
    said = str(scal.get("sysName") or "").lower()
    active = next((m for m in members if m.lower() == said), None) or \
        next((m for m in members if not T.devices[m].get("ha_secondary")), members[0])
    return {m for m in members if m != active}


def apply_snmp(gid, members, scal, tables, overrides):
    """Store one SNMP read for a poll group (one IP: a device, a stack or an HA pair)."""
    T = topo.TOPO
    t = time.time()
    if_names = {int(k): v for k, v in tables.get("ifName", {}).items()}
    g = STATE.groups.setdefault(gid, {})
    prev = g.get("counters", {})
    counters = {}
    silent = silent_members(members, scal)
    for name in members:
        d = T.devices[name]
        ds = STATE.devices[name]
        ds["snmp_ok"] = True
        ds["snmp_ts"] = now()
        ds["sysname"] = scal.get("sysName")
        ds["sysdescr"] = (scal.get("sysDescr") or "")[:200]
        up = scal.get("sysUpTime")
        if up is not None:
            old = ds.get("uptime")
            ds["restarted"] = old is not None and up / 100 + 120 < old
            ds["uptime"] = up / 100
        cpu = None
        if "fgCpu" in scal:
            cpu = scal["fgCpu"]
        elif tables.get("ciscoCpu"):
            vals = list(tables["ciscoCpu"].values())
            cpu = sum(vals) / len(vals)
        elif "sbCpu" in scal:
            cpu = scal["sbCpu"]
        ds["cpu"] = cpu
        mem = None
        if "fgMem" in scal:
            mem = scal["fgMem"]
        elif tables.get("ciscoMemUsed") and tables.get("ciscoMemFree"):
            u = sum(tables["ciscoMemUsed"].values())
            f = sum(tables["ciscoMemFree"].values())
            mem = 100.0 * u / (u + f) if u + f else None
        ds["mem"] = mem
        mapping = {} if name in silent else topo.match_ports([p["p"] for p in d["ports"]], if_names, overrides.get(name, {}))
        ports = {}
        for p in d["ports"]:
            idx = mapping.get(p["p"])
            if idx is None:
                ports[p["p"]] = {"matched": False}
                continue
            k = str(idx)
            rec = {
                "matched": True, "ifName": if_names.get(idx),
                "oper": "up" if tables.get("ifOper", {}).get(k) == 1 else "down",
                "admin": "up" if tables.get("ifAdmin", {}).get(k) == 1 else "down",
                "speed": tables.get("ifSpeed", {}).get(k),
            }
            cur = (tables.get("ifIn", {}).get(k), tables.get("ifOut", {}).get(k),
                   tables.get("ifInErr", {}).get(k, 0) + tables.get("ifOutErr", {}).get(k, 0))
            counters[k] = (t, *cur)
            if k in prev and cur[0] is not None:
                t0, i0, o0, e0 = prev[k]
                dt = max(t - t0, 1)
                if cur[0] >= i0 and cur[1] >= o0:
                    rec["in_bps"] = (cur[0] - i0) * 8 / dt
                    rec["out_bps"] = (cur[1] - o0) * 8 / dt
                rec["err_rate"] = max(cur[2] - e0, 0) * 60 / dt
                sp = (rec["speed"] or 0) * 1e6
                if sp and "in_bps" in rec:
                    rec["util"] = 100 * max(rec["in_bps"], rec["out_bps"]) / sp
            ports[p["p"]] = rec
        ds["ports"] = ports
        ds["ports_matched"] = sum(1 for x in ports.values() if x.get("matched"))
    g["counters"] = counters
    # stack members: the stack answers on one IP; read each member's own state
    stack_state = tables.get("stackState") or {}
    stack_num = tables.get("stackNum") or {}
    for name in members:
        d = T.devices[name]
        ds = STATE.devices[name]
        ds["member_down"] = False
        if d.get("stack_member"):
            mine = [stack_state[i] for i, n in stack_num.items() if n == d["stack_member"] and i in stack_state]
            if stack_num:
                ds["member_down"] = not mine or mine[0] != 4
            else:
                act = [ds["ports"].get(p["p"], {}) for p in d["ports"] if p.get("st") == "Active" and p.get("dst")]
                act = [x for x in act if x.get("matched")]
                ds["member_down"] = len(act) >= 2 and all(x["oper"] == "down" for x in act)
    # FortiGate HA pair
    ha = tables.get("fgHaHost") or {}
    if ha:
        sync = tables.get("fgHaSync") or {}
        hosts = {v: sync.get(k) for k, v in ha.items()}
        for name in members:
            d = T.devices[name]
            if d["kind"] != "fw":
                continue
            ds = STATE.devices[name]
            ds["ha_members"] = len(hosts)
            ds["ha_sync"] = all(v == 2 for v in hosts.values() if v is not None) if len(hosts) > 1 else None
            if d.get("ha_secondary"):
                ds["member_down"] = len(hosts) < 2


def snmp_failed(members, err):
    for name in members:
        ds = STATE.devices[name]
        ds["snmp_ok"] = False
        ds["snmp_error"] = str(err)[:200]


# ---------------- ICMP ----------------
async def ping_many(ips, count=3, timeout=1.5):
    if not ips:
        return {}
    res = await async_multiping(list(ips), count=count, interval=0.3, timeout=timeout,
                                concurrent_tasks=64, privileged=True)
    return {h.address: (h.is_alive, h.avg_rtt, h.packet_loss) for h in res}


# ---------------- demo ----------------
class Demo:
    """Fake data for trying the tool without touching the network."""

    failed = set()          # devices failed by hand in demo mode
    patched = set()         # (device, port) moved by the technician in demo mode
    flap = set()            # (device, port) that keep dropping (scenario)
    boost = {}              # (device, port) -> bits/s forced on the port (scenario)
    errors = {}             # (device, port) -> errors per poll (scenario)
    _flip = {}
    ctr = {}                # (device, port) -> [octets in, octets out, last time, rate bps]

    @classmethod
    def ping(cls, members):
        if all(m in cls.failed for m in members):
            return False, None, 1.0
        reach = topo.TOPO.reach(cls.failed)
        if not any(m in reach for m in members):
            return False, None, 1.0
        return True, random.uniform(0.6, 18.0), 0.0

    @classmethod
    def snmp(cls, gid, members):
        T = topo.TOPO
        idx, names = 0, {}
        # an HA pair answers on one address, as the unit that is active
        pair = [m for m in members if m not in cls.failed][:1] or members[:1]
        fw = T.devices[members[0]]["kind"] == "fw"
        scal = {"sysName": pair[0] if fw else gid, "sysDescr": "Demo device", "sysUpTime": int(time.time() * 100) % 10**9,
                "fgCpu": random.randint(5, 40), "fgMem": random.randint(30, 60)}
        tables = {k: {} for k in WALK}
        dead_cut = set()
        for name in pair if fw else members:
            for p in T.devices[name]["ports"]:
                idx += 1
                k = str(idx)
                names[k] = p["p"]
                tables["ifName"][k] = p["p"]
                peer = p.get("dst")
                active = p.get("st") == "Active" and peer
                moved = (name, p["p"]) in cls.patched
                up = (active or moved) and name not in cls.failed and (peer not in cls.failed or moved)
                if p.get("st") == "Backup" and not moved:
                    up = False
                if (name, p["p"]) in cls.flap and up:
                    cls._flip[(name, p["p"])] = not cls._flip.get((name, p["p"]), False)
                    up = cls._flip[(name, p["p"])]
                tables["ifAdmin"][k] = 1
                tables["ifOper"][k] = 1 if up else 2
                tables["ifSpeed"][k] = 1000
                c = cls.ctr.setdefault((name, p["p"]), [0, 0, time.time(), random.uniform(2e5, 6e7)])
                dt = time.time() - c[2]
                c[2] = time.time()
                if up:
                    rate = c[3] * random.uniform(0.7, 1.3)
                    if (name, p["p"]) in cls.boost:
                        rate = cls.boost[(name, p["p"])] * random.uniform(0.97, 1.0)
                    c[0] += int(rate * dt / 8)
                    c[1] += int(rate * 0.55 * dt / 8)
                tables["ifIn"][k] = c[0]
                tables["ifOut"][k] = c[1]
                e = cls.ctr.setdefault((name, p["p"], "err"), [0])
                e[0] += cls.errors.get((name, p["p"]), 0)
                tables["ifInErr"][k] = e[0]
                tables["ifOutErr"][k] = 0
                if not up and active:
                    dead_cut.add(p["p"])
        alive = [m for m in members if m not in cls.failed]
        for name in members:
            d = T.devices[name]
            if d.get("stack_member"):
                tables["stackNum"][str(d["stack_member"])] = d["stack_member"]
                tables["stackState"][str(d["stack_member"])] = 4 if name in alive else 1
        if any(T.devices[m]["kind"] == "fw" for m in members):
            for i, m in enumerate(alive, 1):
                tables["fgHaHost"][str(i)] = m
                tables["fgHaSync"][str(i)] = 2
        return scal, tables
