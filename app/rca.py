"""Correlation engine: turns logs, polling data, SD-WAN tunnels and the topology into findings
that name the root cause (a device, a cable, a transport, a bottleneck) with the evidence.

No AI here: every finding comes from rules that can be checked. The AI agent explains them.
"""

import asyncio
import collections
import datetime as dt
import logging
import re

from sqlalchemy import select

from . import config, engine, logs, topo
from .db import Finding, Session
from .state import SEVERITIES, STATE, now

log = logging.getLogger("nettwin.rca")
OPEN = {}        # finding key -> id
CACHE = {}       # finding key -> last dict (for the UI and the agent)
LISTENERS = []   # callbacks(new finding dict) e.g. the AI auto-analysis


def th(k):
    return engine.th(k)


def _fmt_bps(b):
    if b is None:
        return "?"
    for unit, div in (("Gb/s", 1e9), ("Mb/s", 1e6), ("kb/s", 1e3)):
        if b >= div:
            return f"{b / div:.1f} {unit}"
    return f"{b:.0f} b/s"


def _ev(r, kind="log"):
    return {"kind": kind, "ts": r["ts"].isoformat() if hasattr(r["ts"], "isoformat") else r["ts"],
            "device": r.get("device"), "port": r.get("port"), "code": r.get("code"), "msg": r.get("msg"),
            "severity": r.get("severity")}


def _metric(device, port, msg):
    return {"kind": "metric", "ts": now().isoformat(), "device": device, "port": port, "code": None, "msg": msg}


def _peer_of(dev, port):
    p = topo.TOPO.port_index.get((dev, port)) or {}
    return p.get("dst"), p.get("dp")


def _changes(devices, before, minutes=60):
    """Configuration changes on these devices shortly before something broke."""
    cut = before - dt.timedelta(minutes=minutes)
    out = []
    for r in logs.recent(minutes=minutes + 30, etypes={"config_change"}):
        if r["device"] in devices and cut <= r["ts"] <= before + dt.timedelta(seconds=30):
            out.append(_ev(r, "change"))
    return out[:5]


def _record_history():
    """Keep the last polls of every port: utilisation, errors and link state changes."""
    T = topo.TOPO
    t = now()
    for name, ds in STATE.devices.items():
        if not ds.get("snmp_ok"):
            continue
        for pn, ps in ds.get("ports", {}).items():
            if not ps.get("matched"):
                continue
            key = (name, pn)
            h = STATE.port_hist.setdefault(key, collections.deque(maxlen=12))
            if h and h[-1]["oper"] != ps.get("oper") and ps.get("admin") != "down":
                STATE.flaps.setdefault(key, []).append(t)
            if not h or (t - h[-1]["t"]).total_seconds() >= config.SNMP_INTERVAL * 0.8:
                h.append({"t": t, "util": ps.get("util"), "err": ps.get("err_rate"), "oper": ps.get("oper"),
                          "in": ps.get("in_bps"), "out": ps.get("out_bps"), "speed": ps.get("speed")})
    for key in list(STATE.flaps):
        STATE.flaps[key] = [x for x in STATE.flaps[key] if (t - x).total_seconds() < 900]
        if not STATE.flaps[key]:
            STATE.flaps.pop(key)


# --------------------------------------------------------------------------- rules
def rule_device_down(out):
    T = topo.TOPO
    down = {n for n, ds in STATE.devices.items() if ds.get("status") == "down"}
    done = set()
    for dev in sorted(down):
        d = T.devices[dev]
        if d["kind"] not in ("router", "switch", "fw") or dev in done:
            continue
        group = [m for m in T.poll_groups.get(T.group_of(dev), [dev]) if m in down] if d.get("stack") else [dev]
        done.update(group)
        name = " + ".join(group)
        behind = sorted(n for n, ds in STATE.devices.items() if ds.get("status") == "unreachable" and ds.get("cause") in group)
        hosts = sorted({h["name"] for h in T.hosts if STATE.hosts.get(h["key"], {}).get("status") == "down"
                        and h["conns"] and all(c["dev"] in down for c in h["conns"])
                        and any(c["dev"] in group for c in h["conns"])})
        since = min((STATE.devices[g].get("last_seen") or now()) for g in group)
        ev, last_words, neigh = [], [], set()
        for r in logs.recent(minutes=30):
            if r["device"] in group and (r["severity"] <= 4 or r["etype"] in ("power", "temperature", "fan", "restart")):
                last_words.append(_ev(r))
            elif r["etype"] in ("link_down", "ospf_down", "bfd_down", "bgp_down", "control_down"):
                peer, _ = _peer_of(r["device"], r["port"]) if r["device"] and r["port"] else (None, None)
                if peer in group or any(g in (r["msg"] or "") for g in group):
                    ev.append(_ev(r))
                    neigh.add(r["device"])
        ev = last_words[-5:] + ev[-15:]
        changes = _changes(set(group) | neigh, since)
        inc = engine.INCIDENT_CACHE.get(dev)
        power = next((e for e in last_words if re.search(r"power|PWR|temperature|THERMAL|fan", (e["code"] or "") + e["msg"], re.I)), None)
        summary = (f"{name} stopped answering ping and SNMP at {since:%H:%M:%S} UTC. "
                   + (f"{len(neigh)} neighbour(s) ({', '.join(sorted(neigh)[:4])}) logged their link or routing "
                      f"adjacency towards it going down at the same moment, so the device itself failed, not one cable. "
                      if neigh else "No neighbour logs yet; the failure is confirmed by ping from the monitor. ")
                   + (f"Its last message before going silent was: {power['msg']} ({power['code']}). " if power else "")
                   + (f"It cuts off {len(behind)} device(s) and {len(hosts)} host(s). " if behind or hosts else "")
                   + (f"A configuration change was made on {changes[0]['device']} shortly before. " if changes else ""))
        actions = []
        if power:
            actions.append("Check the power supply / UPS / temperature in the rack before replacing anything.")
        else:
            actions.append("Check power and the console of the device; a crash leaves a crashinfo file.")
        if inc:
            steps = len(inc["plan"]["steps"])
            actions.append(f"Follow incident #{inc['id']}: move {steps} cable(s) to the backup ports." if steps else
                           f"There is no backup port for {dev}: it has to be repaired or replaced (incident #{inc['id']}).")
        if changes:
            actions.append("Review the configuration change listed in the evidence.")
        out.append({
            "key": f"device_down:{name}", "kind": "device_down",
            "severity": "Disaster" if d["kind"] in ("router", "fw") or "-U-SW" in dev else "High",
            "title": f"{name} is down" + (" (power / temperature alarm before it went silent)" if power else ""),
            "root": dev, "site": d["site"],
            "detail": {"summary": summary, "actions": actions, "devices": group,
                       "impact": {"devices": behind, "hosts": hosts[:60], "hosts_count": len(hosts)},
                       "incident": inc["id"] if inc else None},
            "evidence": ev + changes,
        })
    return out


def rule_links(out):
    """Links that are down between two devices that are up (cable, SFP or port)."""
    T = topo.TOPO
    seen = set()
    recent_down = {}
    for r in logs.recent(minutes=15, etypes={"link_down", "link_up", "link_admin_down"}):
        k = (r["device"], r["port"])
        recent_down.setdefault(k, []).append(r)
    for dev, ds in STATE.devices.items():
        if ds.get("status") != "up":
            continue
        for p in T.devices[dev]["ports"]:
            if p.get("st") != "Active" or not p.get("dst"):
                continue
            ps = ds.get("ports", {}).get(p["p"]) or {}
            via_log = recent_down.get((dev, p["p"]), [])
            log_down = via_log and via_log[0]["etype"] in ("link_down", "link_admin_down")  # newest first
            snmp_down = ps.get("matched") and ps.get("oper") == "down"
            if not (snmp_down or (log_down and not ps.get("matched"))):
                continue
            if engine._port_moved(dev, p["p"]):
                continue
            if len(STATE.flaps.get((dev, p["p"]), [])) >= 4 or \
                    sum(1 for r in via_log if r["etype"] == "link_down") >= 3:
                continue  # reported as flapping
            peer, pport = p["dst"], p.get("dp")
            if peer in T.devices and STATE.devices.get(peer, {}).get("status") in ("down", "unreachable"):
                continue  # explained by the device failure
            key = tuple(sorted([(dev, p["p"]), (peer, str(pport))]))
            if key in seen:
                continue
            seen.add(key)
            admin = ps.get("admin") == "down" or (via_log and via_log[0]["etype"] == "link_admin_down")
            is_dev = peer in T.devices
            cut = T.cut_by_link(dev, peer) if is_dev else []
            ev = [_ev(r) for r in via_log[:4]]
            if is_dev:
                ev += [_ev(r) for r in recent_down.get((peer, pport), [])[:4]]
            hist = list(STATE.port_hist.get((dev, p["p"]), []))
            errs = [h["err"] for h in hist if h.get("err")]
            if errs:
                ev.append(_metric(dev, p["p"], f"Errors before the link went down: up to {max(errs):.0f}/min"))
            changes = _changes({dev, peer}, now()) if admin else []
            host_st = None if is_dev else next((STATE.hosts.get(h["key"], {}).get("status") for h in T.hosts if h["name"] == peer), None)
            if admin:
                summary = f"{dev} {p['p']} towards {peer} {pport or ''} is administratively shut down. This is configuration, not hardware."
                actions = ["Check who shut the port (see the configuration change in the evidence) and 'no shutdown' it if it was a mistake."]
            elif is_dev:
                summary = (f"The link {dev} {p['p']} <-> {peer} {pport or ''} (cable {p.get('label') or '-'}, KNC {p.get('knc') or '-'}) is down "
                           f"while both devices answer. The fault is on this cable: the cable, an SFP, a patch panel or one of the two ports. "
                           + (f"Losing it cuts off {', '.join(cut[:6])}. " if cut else "Traffic should be using the redundant path. ")
                           + ("Errors were rising on the port before it dropped, which points to the cable or SFP. " if errs else ""))
                actions = ["Check both ends of the cable and the SFPs; swap the SFP or patch cord first.",
                           "Look at 'show interfaces' / 'show interfaces transceiver' on both ends."]
            else:
                summary = (f"{dev} {p['p']} towards host {peer} has no link. "
                           + ("The host does not answer ping either: the host is off, or its NIC or cable failed. " if host_st == "down" else ""))
                actions = [f"Check that {peer} is powered on and its NIC / cable (label {p.get('label') or '-'})."]
            out.append({
                "key": f"link:{key[0][0]}|{key[0][1]}|{key[1][0]}|{key[1][1]}", "kind": "link_down",
                "severity": "High" if cut or (is_dev and not admin) else "Average" if not admin else "Warning",
                "title": f"Link down: {dev} {p['p']} <-> {peer} {pport or ''}".strip() + (" (shut)" if admin else ""),
                "root": f"{dev}|{p['p']}", "site": T.devices[dev]["site"],
                "detail": {"summary": summary, "actions": actions, "impact": {"devices": cut, "hosts": [] if is_dev else [peer]},
                           "links": [{"a": dev, "ap": p["p"], "b": peer, "bp": pport}], "label": p.get("label"), "knc": p.get("knc")},
                "evidence": ev + changes,
            })
    return out


def rule_flaps(out):
    T = topo.TOPO
    counts = collections.Counter()
    sample = {}
    for r in logs.recent(minutes=10, etypes={"link_down"}):
        if r["device"] and r["port"]:
            counts[(r["device"], r["port"])] += 1
            sample.setdefault((r["device"], r["port"]), []).append(r)
    for key, ts in STATE.flaps.items():
        counts[key] = max(counts[key], len(ts) // 2)
    for (dev, port), n in counts.items():
        if n < 3 or dev not in T.devices:
            continue
        peer, pport = _peer_of(dev, port)
        hist = list(STATE.port_hist.get((dev, port), []))
        errs = max([h["err"] or 0 for h in hist] or [0])
        out.append({
            "key": f"flap:{dev}|{port}", "kind": "flapping", "severity": "Average",
            "title": f"Link flapping: {dev} {port} <-> {peer or '?'} {pport or ''} ({n} drops in 10 min)".strip(),
            "root": f"{dev}|{port}", "site": T.devices[dev]["site"],
            "detail": {"summary": f"{dev} {port} went down {n} times in the last 10 minutes. A link that keeps dropping and coming back "
                                  f"is almost always a bad cable, a dirty or failing SFP, a duplex/speed mismatch or a loose patch."
                                  + (f" The port also counts {errs:.0f} errors/min." if errs else ""),
                       "actions": ["Replace the patch cord / clean or swap the SFP.", "Compare speed/duplex on both ends.",
                                   "If it keeps flapping, shut the port so traffic stays on the redundant path."],
                       "links": [{"a": dev, "ap": port, "b": peer, "bp": pport}] if peer else [],
                       "impact": {"devices": [peer] if peer in T.devices else [], "hosts": [] if peer in T.devices else [peer] if peer else []}},
            "evidence": [_ev(r) for r in sample.get((dev, port), [])[:8]],
        })
    return out


def rule_bottlenecks(out):
    T = topo.TOPO
    util_th = th("util_pct")
    err_th = th("err_per_min")
    explained = set()  # ports already named as the source of a hotter port's traffic
    order = sorted(STATE.port_hist.items(), key=lambda kv: -max([x.get("util") or 0 for x in list(kv[1])[-4:]] or [0]))
    for (dev, port), hist in order:
        if dev not in T.devices or STATE.devices.get(dev, {}).get("status") != "up":
            continue
        h = list(hist)[-4:]
        if len(h) < 3:
            continue
        p = T.port_index.get((dev, port)) or {}
        peer, pport = p.get("dst"), p.get("dp")
        hot = [x for x in h if (x.get("util") or 0) >= util_th]
        if len(hot) >= 3 and (dev, port) not in explained:
            last = h[-1]
            direction = "out" if (last.get("out") or 0) >= (last.get("in") or 0) else "in"
            rate = last.get(direction)
            # who sends it: on the same device, the ports with the most traffic the other way
            other = "in" if direction == "out" else "out"
            contrib = []
            for pn, ps in STATE.devices[dev].get("ports", {}).items():
                if pn == port or not ps.get("matched") or not ps.get(f"{other}_bps"):
                    continue
                q = T.port_index.get((dev, pn)) or {}
                contrib.append((ps[f"{other}_bps"], pn, q.get("dst")))
            contrib.sort(reverse=True)
            top = [c for c in contrib[:3] if c[0] > (rate or 0) * 0.1]
            explained.update((dev, pn) for _, pn, _ in top)
            cut = T.cut_by_link(dev, peer) if peer in T.devices else []
            sites = sorted({T.devices[n]["site"] for n in cut})
            peak = max(x.get("util") or 0 for x in h)
            backup_hint = any(re.search(r"VEEAM|VEM|BACKUP|SAN|MSA", str(c[2] or ""), re.I) for c in top)
            summary = (f"{dev} {port} towards {peer or '?'} {pport or ''} has been at {peak:.0f}% of its {last.get('speed') or '?'} Mb/s "
                       f"for {len(hot)} polls ({direction} {_fmt_bps(rate)}). This link is the bottleneck. "
                       + (("Most of the traffic enters from " + ", ".join(f"{pn} ({d or '?'}, {_fmt_bps(b)})" for b, pn, d in top) + ". ")
                          if top else "")
                       + ("That looks like a backup or storage transfer. " if backup_hint else "")
                       + (f"Sites behind this link: {', '.join(sites[:8])}. " if sites else ""))
            actions = (["Move the backup window outside working hours or limit its bandwidth (Veeam traffic throttling)."] if backup_hint else []) + [
                "Check whether the traffic is expected; NetFlow on the device would show the exact flows.",
                "If this is normal load, add a second link (LACP) or a faster one."]
            src = f" (traffic from {top[0][2] or top[0][1]})" if top else ""
            out.append({
                "key": f"bottleneck:{dev}|{port}", "kind": "bottleneck", "severity": "Average" if peak >= 95 else "Warning",
                "title": f"Bottleneck: {dev} {port} -> {peer or '?'} at {peak:.0f}%{src}",
                "root": f"{dev}|{port}", "site": T.devices[dev]["site"],
                "detail": {"summary": summary, "actions": actions,
                           "links": [{"a": dev, "ap": port, "b": peer, "bp": pport}] if peer else [],
                           "impact": {"devices": cut, "sites": sites, "hosts": []},
                           "metrics": {"util": [x.get("util") for x in h], "direction": direction,
                                       "top_sources": [{"port": pn, "peer": d, "bps": b} for b, pn, d in top]}},
                "evidence": [_metric(dev, port, f"utilisation {x.get('util') or 0:.0f}% in {_fmt_bps(x.get('in'))} out {_fmt_bps(x.get('out'))}") for x in h]
                + [_metric(dev, pn, f"{_fmt_bps(b)} {other} from {d or '?'}") for b, pn, d in top],
            })
        bad = [x for x in h[-3:] if (x.get("err") or 0) >= err_th]
        if len(bad) >= 2 and h[-1].get("oper") == "up":
            out.append({
                "key": f"errors:{dev}|{port}", "kind": "link_errors", "severity": "Warning",
                "title": f"Errors on {dev} {port} <-> {peer or '?'} ({bad[-1]['err']:.0f}/min)",
                "root": f"{dev}|{port}", "site": T.devices[dev]["site"],
                "detail": {"summary": f"{dev} {port} keeps counting input/output errors ({bad[-1]['err']:.0f}/min). "
                                      f"CRC errors come from a bad cable, a dirty/failing SFP or a duplex mismatch; traffic on it is being retransmitted.",
                           "actions": ["Replace the patch cord or SFP.", "Compare speed/duplex on both ends."],
                           "links": [{"a": dev, "ap": port, "b": peer, "bp": pport}] if peer else [], "impact": {"devices": [], "hosts": []}},
                "evidence": [_metric(dev, port, f"{x.get('err') or 0:.0f} errors/min") for x in h],
            })
    return out


def rule_sdwan(out):
    """Find the transport (site + colour) shared by the degraded or failed tunnels."""
    T = topo.TOPO
    cfg = STATE.settings.get("sdwan", {})
    loss_th, lat_th = float(cfg.get("loss_pct", 2)), float(cfg.get("latency_ms", 150))
    ends = collections.defaultdict(lambda: {"total": 0, "bad": [], "down": []})
    for k, t in STATE.tunnels.items():
        a, b = (t["a"], t["color_a"]), (t["b"], t["color_b"])
        dead_dev = any(STATE.devices.get(x, {}).get("status") in ("down", "unreachable") for x in (t["a"], t["b"]))
        for e in (a, b):
            ends[e]["total"] += 1
            if t["state"] == "down" and not dead_dev:
                ends[e]["down"].append(k)
            elif t["state"] == "up" and ((t.get("loss") or 0) >= loss_th or (t.get("latency") or 0) >= lat_th):
                ends[e]["bad"].append(k)
    for kind in ("down", "bad"):
        remaining = {k for e in ends.values() for k in e[kind]}
        while remaining:
            best = max(ends.items(), key=lambda kv: (len([k for k in kv[1][kind] if k in remaining]), -kv[1]["total"]))
            (dev, color), e = best
            mine = [k for k in e[kind] if k in remaining]
            if not mine:
                break
            ratio = len(mine) / max(1, e["total"])
            if len(mine) < 2 and e["total"] > 1 or ratio < 0.5:
                remaining -= set(mine)
                continue
            remaining -= set(mine)
            tun = [STATE.tunnels[k] for k in mine]
            site = T.devices[dev]["site"] if dev in T.devices else None
            # the physical port that carries this colour
            phys = [p for p in T.devices.get(dev, {}).get("ports", []) if p.get("st") == "Active" and color in str(p.get("role") or "").lower()]
            ev = [_metric(t["a"], None, f"{t['a']} ({t['color_a']}) <-> {t['b']} ({t['color_b']}): "
                  + ("DOWN" if t["state"] == "down" else f"loss {t.get('loss')}%, latency {t.get('latency')} ms, jitter {t.get('jitter')} ms"))
                  for t in tun[:10]]
            for p in phys[:2]:
                ps = STATE.devices.get(dev, {}).get("ports", {}).get(p["p"]) or {}
                if ps.get("matched"):
                    ev.append(_metric(dev, p["p"], f"underlay port {p['p']} -> {p.get('dst')} {p.get('dp') or ''}: "
                                                   f"{ps.get('oper')}, {ps.get('util') or 0:.0f}% used, {ps.get('err_rate') or 0:.0f} errors/min"))
            for r in logs.recent(minutes=20, device=dev):
                if r["etype"] in ("bfd_down", "control_down", "link_down", "vpn_down"):
                    ev.append(_ev(r))
            avg_loss = sum(t.get("loss") or 0 for t in tun) / len(tun)
            avg_lat = sum(t.get("latency") or 0 for t in tun) / len(tun)
            uplink = phys[0] if phys else None
            if kind == "down":
                title = f"SD-WAN {color} transport down at {dev} ({len(mine)}/{e['total']} tunnels)"
                summary = (f"All the {color} tunnels that end on {dev} are down while the router itself answers. "
                           f"The {color} underlay of {site} is broken"
                           + (f": check {dev} {uplink['p']} -> {uplink.get('dst')} {uplink.get('dp') or ''} and the carrier circuit. " if uplink else ". ")
                           + "Traffic should have moved to the other colour.")
                sev = "High"
            else:
                title = f"SD-WAN {color} degraded at {dev}: loss {avg_loss:.1f}%, latency {avg_lat:.0f} ms"
                summary = (f"{len(mine)} of the {e['total']} {color} tunnels from {dev} show loss or delay (average loss {avg_loss:.1f}%, "
                           f"latency {avg_lat:.0f} ms) while the other ends of those tunnels are healthy on their other tunnels. "
                           f"The problem is the {color} path at {site}"
                           + (f" (underlay port {uplink['p']} towards {uplink.get('dst')})" if uplink else "")
                           + ": a congested or faulty carrier circuit, or a saturated uplink. ")
                sev = "Average"
            out.append({
                "key": f"sdwan_{kind}:{dev}|{color}", "kind": "sdwan_transport", "severity": sev, "title": title,
                "root": f"{dev}|{color}", "site": site,
                "detail": {"summary": summary,
                           "actions": ["Check the carrier circuit and the underlay port for errors or saturation.",
                                       "Check 'show sdwan bfd sessions' and 'show sdwan app-route statistics' on the router.",
                                       "Make sure application-aware routing moves critical traffic to the other colour."],
                           "links": [{"a": dev, "ap": uplink["p"], "b": uplink.get("dst"), "bp": uplink.get("dp")}] if uplink else [],
                           "impact": {"devices": [], "sites": [site] if site else [], "hosts": []},
                           "metrics": {"tunnels": len(mine), "of": e["total"], "loss": round(avg_loss, 2), "latency": round(avg_lat, 1)}},
                "evidence": ev,
            })
    return out


def rule_events(out):
    """Restarts, hardware alarms, L2 loops, login attacks, servers, NTP."""
    T = topo.TOPO
    ev30 = logs.recent(minutes=30)
    by = collections.defaultdict(list)
    for r in ev30:
        by[(r["etype"], r["device"])].append(r)
    for (et, dev), rs in by.items():
        if not dev:
            continue
        site = rs[0]["site"]
        up = STATE.devices.get(dev, {}).get("status") in (None, "up")
        if et == "restart" and up:
            before = [r for r in logs.recent(minutes=40, device=dev) if r["etype"] in ("power", "temperature", "fan", "other")
                      and r["severity"] <= 3]
            out.append({"key": f"restart:{dev}", "kind": "restart", "severity": "Warning", "title": f"{dev} restarted",
                        "root": dev, "site": site,
                        "detail": {"summary": f"{dev} restarted at {rs[0]['ts']:%H:%M:%S} UTC." + (
                            f" Just before it logged: {before[0]['msg']}." if before else
                            " Look for a reload command, a crash file or a power event."),
                                   "actions": ["Check 'show version' (last reload reason) and 'dir crashinfo:'."],
                                   "impact": {"devices": [], "hosts": []}},
                        "evidence": [_ev(r) for r in (before[:3] + rs[:3])]})
        elif et in ("power", "fan", "temperature") and up:
            out.append({"key": f"hw:{dev}|{et}", "kind": "hardware", "severity": "High" if et != "fan" else "Average",
                        "title": f"{et.capitalize()} alarm on {dev}", "root": dev, "site": site,
                        "detail": {"summary": f"{dev} reports a {et} problem: {rs[0]['msg']}. Redundant hardware may be keeping it alive for now.",
                                   "actions": ["Check the PSU / fans / rack cooling and the UPS feeding this device."],
                                   "impact": {"devices": [], "hosts": []}},
                        "evidence": [_ev(r) for r in rs[:5]]})
        elif et == "backup_fail":
            h = next((h for h in T.hosts if h["name"] == dev), None)
            my_sw = {c["dev"] for c in (h or {}).get("conns", [])}
            net = [f for f in CACHE.values() if f["kind"] in ("device_down", "link_down", "bottleneck", "flapping")
                   and (str(f.get("root", "")).split("|")[0] in my_sw
                        or dev in f["detail"].get("impact", {}).get("hosts", [])
                        or any(L.get("b") == dev or L.get("a") == dev for L in f["detail"].get("links", [])))]
            out.append({"key": f"backup:{dev}", "kind": "server", "severity": "Average", "title": f"Backup failed on {dev}",
                        "root": dev, "site": site,
                        "detail": {"summary": f"{dev} reports a failed backup: {rs[0]['msg']}. "
                                              + (f"At the same time there is a network problem at this site ({net[0]['title']}), which is the likely cause."
                                                 if net else "No network problem was seen on its path, so look at the job, the repository or the source VM."),
                                   "actions": ["Open the job log in Veeam.", "Check repository space and the source host."],
                                   "impact": {"devices": [], "hosts": [dev]}},
                        "evidence": [_ev(r) for r in rs[:5]]})
        elif et in ("service_fail", "disk") and len(rs) >= 1:
            out.append({"key": f"{et}:{dev}", "kind": "server", "severity": "Warning",
                        "title": f"{'Service crashed' if et == 'service_fail' else 'Disk space'} on {dev}", "root": dev, "site": site,
                        "detail": {"summary": rs[0]["msg"], "actions": ["Check the server event log."], "impact": {"devices": [], "hosts": [dev]}},
                        "evidence": [_ev(r) for r in rs[:5]]})
    # L2 loop: MAC flapping or a storm of STP topology changes at one site
    per_site = collections.defaultdict(list)
    for r in logs.recent(minutes=5, etypes={"mac_flap", "stp"}):
        per_site[r["site"]].append(r)
    for site, rs in per_site.items():
        mac = [r for r in rs if r["etype"] == "mac_flap"]
        if len(mac) >= 3 or len(rs) >= 10:
            devs = collections.Counter(r["device"] for r in rs)
            out.append({"key": f"loop:{site}", "kind": "l2_loop", "severity": "High", "title": f"Possible layer-2 loop at {T.site_name(site)}",
                        "root": devs.most_common(1)[0][0], "site": site,
                        "detail": {"summary": f"{len(mac)} MAC-flap and {len(rs) - len(mac)} STP topology-change messages in 5 minutes at "
                                              f"{T.site_name(site)}, most from {devs.most_common(1)[0][0]}. That is the signature of a loop "
                                              "(a cable between two access ports, or a small unmanaged switch).",
                                   "actions": ["Look at the ports named in the MAC-flap messages and disconnect the extra cable.",
                                               "Enable BPDU guard on access ports."], "impact": {"devices": list(devs), "hosts": []}},
                        "evidence": [_ev(r) for r in rs[:10]]})
    # login attacks
    per_src = collections.defaultdict(list)
    for r in logs.recent(minutes=5, etypes={"auth_fail"}):
        m = re.search(r"(\d{1,3}(?:\.\d{1,3}){3})", r["msg"] or "")
        per_src[m.group(1) if m else r["device"]].append(r)
    for src, rs in per_src.items():
        if len(rs) >= 10:
            out.append({"key": f"auth:{src}", "kind": "security", "severity": "High",
                        "title": f"{len(rs)} failed logins from {src} in 5 minutes", "root": src, "site": rs[0]["site"],
                        "detail": {"summary": f"{len(rs)} failed logins from {src} against {', '.join(sorted({r['device'] or '?' for r in rs})[:5])}. "
                                              "That is a password-guessing attempt or a script with an old password.",
                                   "actions": ["Find who owns this address.", "Block it on the firewall if it is not expected."],
                                   "impact": {"devices": sorted({r['device'] for r in rs if r['device']}), "hosts": []}},
                        "evidence": [_ev(r) for r in rs[:8]]})
    return out


def rule_hosts(out):
    """Hosts that do not answer although their switch port is up: the host, not the network."""
    T = topo.TOPO
    per_site = collections.defaultdict(list)
    for h in T.hosts:
        hs = STATE.hosts.get(h["key"], {})
        if hs.get("status") != "down":
            continue
        ok_port = False
        for c in h["conns"]:
            ps = STATE.devices.get(c["dev"], {}).get("ports", {}).get(c["port"], {})
            if STATE.devices.get(c["dev"], {}).get("status") == "up" and ps.get("matched") and ps.get("oper") == "up":
                ok_port = True
        if ok_port:
            per_site[h["site"]].append(h)
    for site, hs in per_site.items():
        out.append({"key": f"hosts:{site}", "kind": "host", "severity": "Warning",
                    "title": f"{len(hs)} host(s) at {T.site_name(site)} not answering with their switch port up",
                    "root": hs[0]["name"] if len(hs) == 1 else site, "site": site,
                    "detail": {"summary": "These hosts have link on the switch but do not answer ping: the host itself (OS hung, firewall, "
                                          "wrong IP/VLAN) rather than the network. " + ", ".join(f"{h['name']} ({h['ip']})" for h in hs[:12]),
                               "actions": ["Check the host console / iLO.", "Check its IP and VLAN against the IP list."],
                               "impact": {"devices": [], "hosts": [h["name"] for h in hs]}},
                    "evidence": []})
    return out


RULES = [rule_device_down, rule_links, rule_flaps, rule_bottlenecks, rule_sdwan, rule_events, rule_hosts]


# --------------------------------------------------------------------------- loop
def build():
    _record_history()
    out = []
    for rule in RULES:
        try:
            rule(out)
        except Exception:
            log.exception("rule %s", rule.__name__)
    return {f["key"]: f for f in out}


def _merge_ev(old, new):
    seen = {(e.get("ts"), e.get("msg")) for e in old}
    merged = list(old)
    for e in new:
        if e.get("kind") == "metric":
            continue
        if (e.get("ts"), e.get("msg")) not in seen:
            merged.append(e)
    metrics = [e for e in new if e.get("kind") == "metric"]
    return ([e for e in merged if e.get("kind") != "metric"][-40:]) + metrics


async def sync(found):
    new = []
    async with Session() as s:
        for key, f in found.items():
            fid = OPEN.get(key)
            if fid is None:
                row = Finding(key=key, kind=f["kind"], severity=f["severity"], title=f["title"], root=f["root"],
                              site=f["site"], detail=f["detail"], evidence=f["evidence"])
                s.add(row)
                await s.flush()
                OPEN[key] = row.id
                f["id"] = row.id
                new.append(f)
            else:
                row = await s.get(Finding, fid)
                if row:
                    row.title, row.severity, row.detail = f["title"], f["severity"], f["detail"]
                    row.evidence = _merge_ev(row.evidence or [], f["evidence"])
                f["id"] = fid
        for key in [k for k in OPEN if k not in found]:
            row = await s.get(Finding, OPEN.pop(key))
            if row and row.ended is None:
                row.ended = now()
        await s.commit()
    CACHE.clear()
    CACHE.update(found)
    for f in new:
        for cb in LISTENERS:
            try:
                cb(f)
            except Exception:
                log.exception("finding listener")
    if new:
        STATE.bump()


async def load_open():
    async with Session() as s:
        for row in (await s.execute(select(Finding).where(Finding.ended.is_(None)))).scalars():
            OPEN[row.key] = row.id


async def rca_loop():
    await load_open()
    await asyncio.sleep(10)
    while True:
        try:
            if config.DEMO_MODE:
                logs.DemoLogs.tick()
            await sync(build())
        except Exception:
            log.exception("rca loop")
        await asyncio.sleep(config.RCA_INTERVAL)


def sev_at_least(sev, minimum):
    return SEVERITIES.index(sev) >= SEVERITIES.index(minimum)
