"""Log collection: syslog (UDP/TCP) and SNMP traps from routers, switches, firewalls and servers.

Every line is mapped to a device of the topology (by source IP), normalized to an event type
(link_down, ospf_down, restart, auth_fail, backup_fail ...) and stored. The last events are also
kept in memory for the correlation engine.
"""

import asyncio
import collections
import datetime as dt
import logging
import random
import re
import time

from sqlalchemy import and_, desc, or_, select

from . import config, people, topo
from .db import LogEvent, Session
from .state import STATE, now

log = logging.getLogger("nettwin.logs")
RECENT = collections.deque(maxlen=20000)  # newest events, as dicts
_queue = []
_rate = {}  # src ip -> [window start, count]
STATS = {"received": 0, "dropped": 0, "unknown_src": 0, "by_source": collections.Counter()}
# Did the listeners actually get their ports? On a shared host they may not (see docs/deploy-zabbix.md).
RECV = {"syslog": {"ok": False, "port": None, "error": "not started"},
        "trap": {"ok": False, "port": None, "error": "not started"}}

SEV_NAMES = ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"]
FGT_LEVEL = {"emergency": 0, "alert": 1, "critical": 2, "error": 3, "warning": 4, "notice": 5,
             "notification": 5, "information": 6, "debug": 7}
MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


# --------------------------------------------------------------------------- source -> device
_ipmap = {"version": -1, "map": {}}


def ip_map():
    """Management IPs of devices (stack / HA group IP -> group) and host IPs."""
    if _ipmap["version"] == id(STATE.cfg):
        return _ipmap["map"]
    T = topo.TOPO
    out = {}
    for name, c in STATE.cfg.items():
        if c.get("ip") and name in T.devices:
            out.setdefault(c["ip"], ("device", T.group_of(name)))
    for h in T.hosts:
        if h.get("ip"):
            out.setdefault(h["ip"], ("host", h["name"]))
    _ipmap.update(version=id(STATE.cfg), map=out)
    return out


def resolve(src_ip, hostname, iface):
    """-> (device or host name, site, port-mapping port name)"""
    T = topo.TOPO
    kind, name = ip_map().get(src_ip, (None, None))
    if not name and hostname:
        hn = hostname.split(".")[0].upper()
        hits = [n for n in T.devices if n.upper() == hn] or \
               [n for n in T.devices if len(hn) >= 6 and (n.upper().endswith(hn) or hn.endswith(n.upper()))]
        if len(hits) == 1:
            kind, name = "device", T.group_of(hits[0])
        if not name:
            for h in T.hosts:
                if h["name"].upper() == hn:
                    kind, name = "host", h["name"]
                    break
    if kind == "device":
        dev = T.member_for(name, iface) if iface else T.poll_groups.get(name, [name])[0]
        return dev, T.devices[dev]["site"], T.port_for(dev, iface) if iface else None
    if kind == "host":
        h = next((h for h in T.hosts if h["name"] == name), None)
        return name, h["site"] if h else None, None
    return None, None, None


# --------------------------------------------------------------------------- parsing
RX_PRI = re.compile(r"^<(\d{1,3})>")
RX_5424 = re.compile(r"^1 (\S+) (\S+) (\S+) (\S+) (\S+) (?:-|\[.*?\]) ?(.*)$", re.S)
RX_3164 = re.compile(r"^(?:\d+: )?\*?\.?([A-Z][a-z]{2})\s+(\d{1,2}) (?:\d{4} )?(\d\d:\d\d:\d\d)(?:\.\d+)?(?: [A-Z]{2,5})?:? (.*)$", re.S)
RX_CISCO = re.compile(r"%([A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*?)-(\d)-([A-Z0-9_]+(?:-\d+)?)\s*:\s*(.*)", re.S)
RX_KV = re.compile(r'(\w+)=("(?:[^"\\]|\\.)*"|\S+)')
RX_IF = re.compile(r"\b((?:GigabitEthernet|TenGigabitEthernet|TwentyFiveGigE|FortyGigabitEthernet|HundredGigE|"
                   r"FastEthernet|Ethernet|Port-channel|Vlan|Tunnel|Loopback|Gi|Te|Fa|Po|gi|te)\s?\d+(?:/\d+)*(?:\.\d+)?|"
                   r"port\d+)\b")
RX_WIN = re.compile(r"(?:EventID|Event ID|EventId)[=: ]+(\d+)", re.I)


def classify(code, msg, fields=None):
    """Event type from a Cisco mnemonic, a FortiGate log or the message text."""
    c = (code or "").upper()
    m = msg.lower()
    f = fields or {}
    if c.endswith("UPDOWN") or "linkdown" in c or "linkup" in c or "changed state to" in m or "interface status changed" in m:
        if "administratively down" in m:
            return "link_admin_down"
        if re.search(r"changed state to down|status=down|linkdown|link down|is down", m + " " + c.lower()):
            return "link_down"
        if re.search(r"changed state to up|status=up|linkup|link up", m + " " + c.lower()):
            return "link_up"
    if "OSPF" in c and "ADJCHG" in c or "ospf" in m and "neighbor" in m and ("down" in m or "full" in m):
        return "ospf_down" if re.search(r"to down|down:|dead timer|interface down", m) else "ospf_up"
    if "BGP" in c and ("ADJCHANGE" in c or "NOTIFICATION" in c):
        return "bgp_down" if "down" in m else "bgp_up"
    if "BFD" in c or "bfd" in m and "session" in m:
        return "bfd_down" if "down" in m else "bfd_up"
    if "CONTROL" in c and "SDWAN" in c or "control connection" in m:
        return "control_down" if "down" in m else "control_up"
    if c.endswith("RESTART") or c.endswith("RELOAD") or "coldstart" in c.lower() or "warmstart" in c.lower() \
            or "system restart" in m or "rebooted" in m or f.get("EventID") in ("6008", "41", "1074", "6005"):
        return "restart"
    if "PWR" in c or "POWER" in c or "power supply" in m or "psu" in m:
        return "power"
    if "FAN" in c or "fan " in m and ("fail" in m or "fault" in m):
        return "fan"
    if "TEMP" in c or "temperature" in m:
        return "temperature"
    if "STACKMGR" in c or "stack" in m and ("removed" in m or "added" in m):
        return "stack"
    if "MACFLAP" in c or "flapping between port" in m:
        return "mac_flap"
    if "SPANTREE" in c or "topology change" in m:
        return "stp"
    if "ERR_DISABLE" in c or "err-disable" in m:
        return "err_disable"
    if "DUPADDR" in c or "duplicate address" in m or "ip conflict" in m:
        return "dup_ip"
    if "CPUHOG" in c or "cpu" in m and ("high" in m or "threshold" in m):
        return "cpu_high"
    if "LOGIN_FAILED" in c or "login failed" in m or "authentication fail" in m or f.get("EventID") in ("4625", "4771"):
        return "auth_fail"
    if f.get("EventID") == "4740" or "account locked" in m:
        return "account_locked"
    if "CONFIG_I" in c or "configuration changed" in m or "attribute configured" in m or "config change" in m:
        return "config_change"
    if "ha " in m and ("failover" in m or "state changed" in m or "member" in m) or "HA" in c and "STATE" in c:
        return "ha_failover"
    if "ipsec" in m and ("down" in m or "fail" in m):
        return "vpn_down"
    if "veeam" in m or f.get("SourceName", "").lower().startswith("veeam"):
        if re.search(r"\bfailed\b|\berror\b", m):
            return "backup_fail"
        if "warning" in m:
            return "backup_warning"
        return "backup"
    if f.get("EventID") in ("7031", "7034", "7023", "7024") or "terminated unexpectedly" in m:
        return "service_fail"
    if "NTP" in c or "chronyd" in m or "ntpd" in m or "clock" in m and ("unsync" in m or "not synchronized" in m):
        return "ntp"
    if "disk" in m and ("full" in m or "low" in m or "space" in m):
        return "disk"
    return "other"


def parse(raw, src_ip):
    """One syslog datagram -> event dict (not yet stored)."""
    text = raw.strip().replace("\x00", "")
    sev, fac = 6, 1
    m = RX_PRI.match(text)
    if m:
        pri = int(m.group(1))
        fac, sev = pri >> 3, pri & 7
        text = text[m.end():]
    host, prog, ts = None, None, None
    m5 = RX_5424.match(text)
    if m5:
        try:
            ts = dt.datetime.fromisoformat(m5.group(1).replace("Z", "+00:00"))
        except ValueError:
            ts = None
        host, prog, body = m5.group(2), m5.group(3), m5.group(6)
    else:
        body = text
        m3 = RX_3164.match(text)
        if m3:
            body = m3.group(4)
            # "host tag: msg" or "host %MNEMONIC" or just "%MNEMONIC" / "seq: %MNEMONIC"
            parts = body.split(" ", 1)
            if len(parts) == 2 and not parts[0].startswith("%") and not parts[0].endswith(":") and "=" not in parts[0]:
                host, body = parts[0], parts[1]
            mt = re.match(r"^([\w\-\./\[\]]+):\s(.*)$", body, re.S)
            if mt and not mt.group(1).startswith("%"):
                prog, body = re.sub(r"\[\d+\]$", "", mt.group(1)), mt.group(2)
    body = re.sub(r"^\d+:\s+", "", body)
    code, fields = None, {}
    mc = RX_CISCO.search(body)
    if mc:
        code = f"%{mc.group(1)}-{mc.group(2)}-{mc.group(3)}"
        sev = int(mc.group(2))
        msg = mc.group(4).strip()
    elif "logid=" in body or "devname=" in body:  # FortiGate key=value
        fields = {k: v.strip('"') for k, v in RX_KV.findall(body)}
        code = fields.get("logid")
        host = host or fields.get("devname")
        sev = FGT_LEVEL.get(fields.get("level", ""), sev)
        msg = fields.get("msg") or fields.get("logdesc") or body
        extra = [f"{k}={fields[k]}" for k in ("logdesc", "interface", "status", "action", "user", "srcip", "ui") if k in fields]
        if extra and msg not in extra:
            msg = f"{msg} ({', '.join(extra)})"
    else:
        msg = body.strip()
        mw = RX_WIN.search(msg)
        if mw:
            fields["EventID"] = mw.group(1)
            code = f"EventID {mw.group(1)}"
        if prog:
            fields["SourceName"] = prog
    iface = None
    mi = RX_IF.search(fields.get("interface", "") or msg)
    if mi:
        iface = mi.group(1)
    etype = classify(code, msg + " " + str(fields.get("logdesc", "")) + " " + (prog or ""), fields)
    return {"ts": ts, "host": host, "prog": prog, "severity": sev, "code": code, "msg": msg[:2000],
            "iface": iface, "etype": etype}


def ingest(ev, src_ip, source="syslog"):
    """Resolve the sender, keep the event in memory and queue it for the database."""
    s = STATE.settings.get("logs", {})
    rl = _rate.setdefault(src_ip, [time.time(), 0])
    if time.time() - rl[0] > 1:
        rl[0], rl[1] = time.time(), 0
    rl[1] += 1
    if rl[1] > 300:  # one sender flooding: keep the box alive
        STATS["dropped"] += 1
        return None
    dev, site, port = resolve(src_ip, ev.get("host"), ev.get("iface"))
    if not dev:
        STATS["unknown_src"] += 1
        if s.get("known_sources_only"):
            return None
    t = now()
    rec = {"ts": t, "src": src_ip, "device": dev, "site": site, "severity": ev["severity"], "source": source,
           "etype": ev["etype"], "port": port or ev.get("iface"), "code": ev.get("code"),
           "msg": ev["msg"] if dev or not ev.get("host") else f"[{ev['host']}] {ev['msg']}"}
    RECENT.append(rec)
    _queue.append(rec)
    STATS["received"] += 1
    STATS["by_source"][source] += 1
    apply_state(rec)
    people.from_log(rec)
    return rec


def add_event(device, etype, msg, severity=5, port=None, code=None, source="sdwan", src="vmanage", ts=None):
    """Events produced inside the monitor (SD-WAN poller, demo)."""
    T = topo.TOPO
    site = T.devices[device]["site"] if device in T.devices else next(
        (h["site"] for h in T.hosts if h["name"] == device), None)
    rec = {"ts": ts or now(), "src": src, "device": device, "site": site, "severity": severity, "source": source,
           "etype": etype, "port": port, "code": code, "msg": msg}
    RECENT.append(rec)
    _queue.append(rec)
    STATS["received"] += 1
    STATS["by_source"][source] += 1
    apply_state(rec)
    return rec


# --------------------------------------------------------------------------- events -> live state
# Traps and syslog are the push side of the network: %LINK-3-UPDOWN arrives the moment the link
# changes, while the SNMP pass that reads the same port can be a minute away. So a link event is
# applied to STATE now, the engine re-evaluates, and the browser is told over /api/stream. The
# pollers stay the authority: the next SNMP pass overwrites whatever a trap put there.
LINK_STATE = {"link_down": "down", "link_up": "up", "link_admin_down": "down"}
# The one device-down signal a push source can carry: the device itself saying it is going away.
# Silence has no packet, so a device that simply stops is still the poller's job to find.
DEVICE_DOWN_CODES = ("%SYS-2-SHUTDOWN", "%SYS-5-RELOAD", "%SYS-5-REBOOT", "%SYS-6-REBOOT")


def apply_state(rec):
    """Apply one parsed event to STATE. Returns what changed, for the log line."""
    dev = rec.get("device")
    T = topo.TOPO
    if not dev or dev not in T.devices:
        return []
    ds = STATE.devices.get(dev)
    if ds is None:
        return []
    etype, port = rec.get("etype"), rec.get("port")
    changed = []
    if etype in LINK_STATE and port and (dev, port) in T.port_index:
        ps = ds.setdefault("ports", {}).setdefault(port, {"matched": True, "admin": "up"})
        ps["matched"] = True  # the trap named the interface, so the port mapping does know it
        ps.setdefault("admin", "up")
        if etype == "link_admin_down":
            ps["admin"] = "down"
        want = LINK_STATE[etype]
        if ps.get("oper") != want:
            ps["oper"] = want
            ps["oper_src"] = rec.get("source") or "trap"
            ps["oper_at"] = rec.get("ts") or now()
            changed.append(f"{dev} {port} {want}")
        if want == "up":
            ds["last_seen"] = rec.get("ts") or now()
    elif (rec.get("code") or "").upper() in DEVICE_DOWN_CODES:
        ds["ping_ok"] = False
        ds["fails"] = max(ds.get("fails") or 0, STATE.settings.get("thresholds", {}).get("ping_fails", 3))
        changed.append(f"{dev} going down")
    elif etype == "restart":
        ds["restarted"] = True
        ds["restart_seen"] = now()
        changed.append(f"{dev} restarted")
    if not changed:
        return []
    STATE.bump()
    try:
        from . import engine
        engine.schedule_evaluate()
    except Exception:
        log.exception("scheduling an evaluation after %s", changed)
    return changed


async def flush_loop():
    while True:
        await asyncio.sleep(2)
        await flush()


async def flush():
    global _queue
    if not _queue:
        return
    batch, _queue = _queue, []
    try:
        async with Session() as s:
            s.add_all([LogEvent(**r) for r in batch])
            await s.commit()
    except Exception:
        log.exception("storing %d log events", len(batch))


# --------------------------------------------------------------------------- receivers
class SyslogUDP(asyncio.DatagramProtocol):
    def datagram_received(self, data, addr):
        if not STATE.settings.get("logs", {}).get("syslog", True):
            return
        try:
            ingest(parse(data.decode("utf-8", "replace"), addr[0]), addr[0])
        except Exception:
            log.exception("syslog from %s", addr[0])


async def syslog_tcp(reader, writer):
    peer = writer.get_extra_info("peername")[0]
    try:
        while True:
            line = await reader.readline()
            if not line:
                break
            text = line.decode("utf-8", "replace")
            # octet-counted framing: "123 <189>..."
            text = re.sub(r"^\d+ (?=<\d+>)", "", text)
            ingest(parse(text, peer), peer)
    except Exception:
        log.exception("syslog tcp from %s", peer)
    finally:
        writer.close()


async def start_receivers():
    loop = asyncio.get_running_loop()
    RECV["syslog"].update(port=config.SYSLOG_PORT, ok=False, error="not started")
    RECV["trap"].update(port=config.TRAP_PORT, ok=False, error="not started")
    try:
        await loop.create_datagram_endpoint(SyslogUDP, local_addr=("0.0.0.0", config.SYSLOG_PORT))
        await asyncio.start_server(syslog_tcp, "0.0.0.0", config.SYSLOG_PORT)
        RECV["syslog"].update(ok=True, error=None)
        log.info("Syslog on UDP/TCP %d", config.SYSLOG_PORT)
    except OSError as e:
        RECV["syslog"].update(ok=False, error=str(e))
        log.error("Syslog port %d: %s", config.SYSLOG_PORT, e)
    try:
        start_trap_receiver()
        RECV["trap"].update(ok=True, error=None)
        log.info("SNMP traps on UDP %d", config.TRAP_PORT)
    except Exception as e:
        RECV["trap"].update(ok=False, error=str(e))
        log.error("SNMP trap port %d: %s (another listener probably owns it; see docs/deploy-zabbix.md)",
                  config.TRAP_PORT, e)


TRAP_NAMES = {
    "1.3.6.1.6.3.1.1.5.1": ("coldStart", "restart", 4),
    "1.3.6.1.6.3.1.1.5.2": ("warmStart", "restart", 4),
    "1.3.6.1.6.3.1.1.5.3": ("linkDown", "link_down", 3),
    "1.3.6.1.6.3.1.1.5.4": ("linkUp", "link_up", 5),
    "1.3.6.1.6.3.1.1.5.5": ("authenticationFailure", "auth_fail", 4),
}
IFDESCR = ("1.3.6.1.2.1.2.2.1.2", "1.3.6.1.2.1.31.1.1.1.1")


def start_trap_receiver():
    from pysnmp.carrier.asyncio.dgram import udp
    from pysnmp.entity import config as scfg
    from pysnmp.entity import engine as seng
    from pysnmp.entity.rfc3413 import ntfrcv

    eng = seng.SnmpEngine()
    scfg.add_transport(eng, udp.DOMAIN_NAME, udp.UdpTransport().open_server_mode(("0.0.0.0", config.TRAP_PORT)))
    community = STATE.settings.get("logs", {}).get("trap_community", "public")
    scfg.add_v1_system(eng, "nettwin-trap", community)

    def cb(snmp_engine, ref, ctx_engine, ctx_name, var_binds, cb_ctx):
        try:
            exec_ctx = snmp_engine.message_dispatcher.get_transport_info(ref)
            src = exec_ctx[1][0]
        except Exception:
            src = "0.0.0.0"
        oid, iface, rest = None, None, []
        for name, val in var_binds:
            n, v = str(name), val.prettyPrint()
            if n == "1.3.6.1.6.3.1.1.4.1.0":
                oid = v
            elif n.startswith(IFDESCR):
                iface = v
            elif not n.startswith("1.3.6.1.2.1.1.3"):
                rest.append(f"{n}={v}")
        nm, etype, sev = TRAP_NAMES.get(oid, (oid or "trap", "other", 5))
        msg = f"SNMP trap {nm}" + (f" {iface}" if iface else "") + (f" ({'; '.join(rest[:4])})" if rest else "")
        ev = {"severity": sev, "code": nm, "msg": msg[:2000], "iface": iface, "etype": etype if etype != "other"
              else classify(nm, msg), "host": None}
        ingest(ev, src, source="trap")

    ntfrcv.NotificationReceiver(eng, cb)


# --------------------------------------------------------------------------- queries
def recent(minutes=15, etypes=None, device=None):
    cut = now() - dt.timedelta(minutes=minutes)
    out = []
    for r in reversed(RECENT):
        if r["ts"] < cut:
            break
        if etypes and r["etype"] not in etypes:
            continue
        if device and r["device"] != device:
            continue
        out.append(r)
    return out


async def search(device=None, site=None, text=None, etype=None, max_sev=None, since=None, until=None,
                 limit=200, before_id=None):
    q = select(LogEvent).order_by(desc(LogEvent.ts), desc(LogEvent.id)).limit(min(int(limit), 2000))
    conds = []
    if device:
        conds.append(or_(LogEvent.device == device, LogEvent.device.like(device + "%")))
    if site:
        conds.append(LogEvent.site == site)
    if text:
        conds.append(or_(LogEvent.msg.ilike(f"%{text}%"), LogEvent.code.ilike(f"%{text}%")))
    if etype:
        conds.append(LogEvent.etype.in_(etype.split(",")) if "," in etype else LogEvent.etype == etype)
    if max_sev is not None:
        conds.append(LogEvent.severity <= int(max_sev))
    if since:
        conds.append(LogEvent.ts >= since)
    if until:
        conds.append(LogEvent.ts <= until)
    if before_id:
        conds.append(LogEvent.id < int(before_id))
    if conds:
        q = q.where(and_(*conds))
    async with Session() as s:
        return (await s.execute(q)).scalars().all()


def event_json(r):
    g = (lambda k: r[k]) if isinstance(r, dict) else (lambda k: getattr(r, k))
    ts = g("ts")
    if ts is not None and ts.tzinfo is None:
        ts = ts.replace(tzinfo=dt.timezone.utc)
    return {"id": None if isinstance(r, dict) else r.id, "ts": ts.isoformat() if ts else None, "src": g("src"),
            "device": g("device"), "site": g("site"), "severity": g("severity"), "sev": SEV_NAMES[min(7, max(0, g("severity")))],
            "source": g("source"), "etype": g("etype"), "port": g("port"), "code": g("code"), "msg": g("msg")}


# --------------------------------------------------------------------------- demo logs
class DemoLogs:
    """Syslog that the real devices would send, for demo mode."""

    known_down = set()
    port_state = {}   # (dev, port) -> last oper seen
    last_noise = 0.0

    @classmethod
    def tick(cls):
        T = topo.TOPO
        from .poller import Demo
        # neighbours report the link to a failed device going down; routers lose OSPF / BFD
        for dev in list(Demo.failed - cls.known_down):
            cls.known_down.add(dev)
            last = random.choice([
                ("power", 1, "Power supply 1 is not responding", "%PLATFORM_ENV-1-PWR"),
                ("temperature", 2, "Temperature exceeded shutdown threshold", "%PLATFORM_THERMAL-2-OVERTEMP_SHUTDOWN"),
                (None, 0, "", ""),
            ])
            if last[0]:
                add_event(dev, last[0], last[2], severity=last[1], code=last[3], source="syslog",
                          src=STATE.cfg.get(dev, {}).get("ip") or "demo", ts=now() - dt.timedelta(seconds=40))
            for L in T.links_of(dev):
                peer, pport = (L["b"], L["bp"]) if L["a"] == dev else (L["a"], L["ap"])
                if peer in Demo.failed:
                    continue
                ifn = _long_if(pport)
                add_event(peer, "link_down", f"Interface {ifn}, changed state to down", severity=3, port=pport,
                          code="%LINK-3-UPDOWN", source="syslog", src=STATE.cfg.get(peer, {}).get("ip") or "demo")
                if T.devices[peer]["kind"] == "router" or "-U-SW" in peer:
                    add_event(peer, "ospf_down", f"Process 1, Nbr {T.devices[dev].get('ip') or dev} on {ifn} from FULL to DOWN, "
                              f"Neighbor Down: Interface down or detached", severity=5, port=pport,
                              code="%OSPF-5-ADJCHG", source="syslog", src=STATE.cfg.get(peer, {}).get("ip") or "demo")
        for dev in list(cls.known_down - Demo.failed):
            cls.known_down.discard(dev)
            add_event(dev, "restart", "System restarted --", severity=5, code="%SYS-5-RESTART",
                      source="syslog", src=STATE.cfg.get(dev, {}).get("ip") or "demo")
            for L in T.links_of(dev):
                peer, pport = (L["b"], L["bp"]) if L["a"] == dev else (L["a"], L["ap"])
                add_event(peer, "link_up", f"Interface {_long_if(pport)}, changed state to up", severity=3, port=pport,
                          code="%LINK-3-UPDOWN", source="syslog", src=STATE.cfg.get(peer, {}).get("ip") or "demo")
        # link flaps chosen by the demo scenario
        for (dev, port) in list(Demo.flap):
            up = STATE.devices.get(dev, {}).get("ports", {}).get(port, {}).get("oper")
            prev = cls.port_state.get((dev, port))
            if up and up != prev:
                add_event(dev, "link_up" if up == "up" else "link_down",
                          f"Interface {_long_if(port)}, changed state to {up}", severity=3, port=port,
                          code="%LINK-3-UPDOWN", source="syslog", src=STATE.cfg.get(dev, {}).get("ip") or "demo")
                cls.port_state[(dev, port)] = up
        # background noise every ~20 s
        if time.time() - cls.last_noise > 20:
            cls.last_noise = time.time()
            devs = [n for n in T.devices if n not in Demo.failed and STATE.cfg.get(n, {}).get("ip")]
            if devs:
                d = random.choice(devs)
                et, msg, code = random.choice([
                    ("config_change", "Configured from console by admin on vty0 (100.125.0.6)", "%SYS-5-CONFIG_I"),
                    ("other", "Login Success [user: noc] [Source: 100.125.0.6] [localport: 22]", "%SEC_LOGIN-5-LOGIN_SUCCESS"),
                    ("ntp", "NTP synced to peer 10.17.1.97", "%NTP-5-PEERSYNC"),
                    ("other", "SSH2 Session request from 100.125.0.6 (tty = 0) using crypto cipher 'aes256-ctr'", "%SSH-5-SSH2_SESSION"),
                ])
                add_event(d, et, msg, severity=5, code=code, source="syslog", src=STATE.cfg.get(d, {}).get("ip") or "demo")


def _long_if(p):
    p = str(p or "").replace(" (SFP)", "")
    return re.sub(r"^G(?=\d)", "GigabitEthernet", re.sub(r"^Port(?=\d)", "port", p))
