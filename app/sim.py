"""Simulated configuration changes: the console's change set, what it does to the topology,
and the impact report.

Nothing in here touches the poller, the problems or incidents tables, a device, or the database.
A change set is a list of interface overrides that arrives with one request and is evaluated
right here: the caller gets the overlay and the impact back and nothing is kept. That is what
makes every view agree while the change set lasts, and what makes it disappear the moment the
browser tab that made it goes away.
"""

import datetime as dt
import html
import re

from . import topo

OPS = ("shut", "mode", "vlan", "allowed", "ip", "desc")
OP_LABEL = {
    "shut": "shutdown",
    "mode": "switchport mode",
    "vlan": "access vlan",
    "allowed": "trunk allowed vlan",
    "ip": "ip address",
    "desc": "description",
}
# how many interfaces one device may carry in the change set, and the whole set
MAX_IFACES = 240
MAX_CHANGES = 3000
VIRTUAL_IF = re.compile(r"^(Vlan|Lo|Po|Tunnel|Port|G|Te|Gi|Eth)\d[\d/.]*$", re.I)


def _index(rows):
    """The change set as {device: {iface: {op: value}}}."""
    by_dev = {}
    for r in rows:
        by_dev.setdefault(r["device"], {}).setdefault(r["iface"], {})[r["op"]] = r["value"]
    return by_dev


# ---------------------------------------------------------------- value helpers
def _int(v):
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return None


def _vlanset(v):
    if v is None:
        return None
    s = str(v).strip().lower()
    if s in ("all", "*", ""):
        return None
    out = set()
    for part in re.split(r"[,\s]+", s):
        m = re.fullmatch(r"(\d+)\s*-\s*(\d+)", part)
        if m:
            lo, hi = int(m.group(1)), int(m.group(2))
            if 0 < lo <= hi <= 4094:
                out.update(range(lo, min(hi, lo + 512) + 1))
        elif part.isdigit():
            out.add(int(part))
    return out or None


def classify(v):
    """Port mapping VLAN cell -> (mode, access vlan, allowed set)."""
    s = "" if v is None else str(v).strip()
    low = s.lower()
    if not s or low in ("n/a", "na", "none", "null", "-", "tbc", "tbd"):
        return "unknown", None, None
    if "trunk" in low or "," in low:
        nums = _vlanset(s.replace("trunk", ""))
        return "trunk", None, nums
    if re.fullmatch(r"\d+", s):
        return "access", int(s), None
    if low in ("l3", "routed", "untagged", "l2"):
        return "routed", None, None
    return "unknown", None, None


def _serial(v):
    return "" if v is None else str(v)


# ---------------------------------------------------------------- evaluation
def evaluate(T, ov):
    """Topology state with the overrides in `ov` in place.

    ov: {device: {iface: {op: value}}}. Returns the per-port state, the links that are down,
    the devices still connected to the root and the hosts that still have a path.
    """
    ports = {}
    for dev, D in T.devices.items():
        dev_ov = ov.get(dev) or {}
        for p in D["ports"]:
            mode, vlan, allowed = classify(p.get("vlan"))
            st = {"admin": "up", "mode": mode, "vlan": vlan, "allowed": allowed}
            o = dev_ov.get(p["p"]) or {}
            if _serial(o.get("shut")) in ("1", "true", "yes", "down"):
                st["admin"] = "down"
            if o.get("mode") in ("access", "trunk", "routed"):
                st["mode"] = o["mode"]
            if _int(o.get("vlan")) is not None:
                st["vlan"] = _int(o["vlan"])
            if o.get("allowed") is not None:
                st["allowed"] = _vlanset(o["allowed"])
            if o.get("ip") is not None:
                st["ip"] = _serial(o["ip"])
            ports[(dev, p["p"])] = st

    links = {}
    for i, L in enumerate(T.links):
        if L.get("backup"):
            continue
        links[i] = link_state(ports, L)

    adj = {n: set() for n in T.devices}
    for i, L in enumerate(T.links):
        if L.get("backup") or links.get(i, ("up", ""))[0] == "down":
            continue
        if L["a"] in adj and L["b"] in adj:
            adj[L["a"]].add(L["b"])
            adj[L["b"]].add(L["a"])
    # stack members and HA pairs share an internal link
    for d in T.devices.values():
        for other in T.devices.values():
            if other is d:
                continue
            if d.get("stack") and d.get("stack") == other.get("stack"):
                adj[d["name"]].add(other["name"])

    roots = [T.root] + [n for n, d in T.devices.items()
                        if T.root and d.get("stack") and d.get("stack") == T.devices[T.root].get("stack")]
    seen = {r for r in roots if r in adj}
    stack = list(seen)
    while stack:
        x = stack.pop()
        for y in adj.get(x, ()):
            if y not in seen:
                seen.add(y)
                stack.append(y)

    hosts = {}
    for h in T.hosts:
        hosts[h["key"]] = host_up(T, ports, seen, h)

    return {"ports": ports, "links": links, "reachable": seen, "hosts": hosts, "adj": adj}


def link_state(ports, L):
    pa = ports.get((L["a"], L.get("ap")))
    pb = ports.get((L["b"], L.get("bp")))
    if pa and pa["admin"] == "down":
        return "down", f"{L['a']} {L.get('ap')} is shut down"
    if pb and pb["admin"] == "down":
        return "down", f"{L['b']} {L.get('bp')} is shut down"
    if pa and pb:
        ma, mb = pa["mode"], pb["mode"]
        if ma == "access" and mb == "trunk" and pb["allowed"] and pa["vlan"] not in pb["allowed"]:
            return "down", f"VLAN {pa['vlan']} is not carried by the trunk on {L['b']} {L.get('bp')}"
        if mb == "access" and ma == "trunk" and pa["allowed"] and pb["vlan"] not in pa["allowed"]:
            return "down", f"VLAN {pb['vlan']} is not carried by the trunk on {L['a']} {L.get('ap')}"
        if ma == "access" and mb == "access" and pa["vlan"] and pb["vlan"] and pa["vlan"] != pb["vlan"]:
            return "down", f"VLAN mismatch: {pa['vlan']} on {L['a']}, {pb['vlan']} on {L['b']}"
    return "up", ""


def host_up(T, ports, reachable, h):
    hv = _int(h.get("vlan"))
    for c in h["conns"]:
        dev, port = c["dev"], c["port"]
        if dev not in reachable:
            continue
        p = T.port_index.get((dev, port))
        if not p or p.get("st") != "Active":
            continue
        st = ports.get((dev, port))
        if st:
            if st["admin"] == "down":
                continue
            if st["mode"] == "access" and hv is not None and st["vlan"] is not None and st["vlan"] != hv:
                continue
            if st["mode"] == "trunk" and hv is not None and hv != 1:
                continue
        return True
    return False


# ---------------------------------------------------------------- the change set
def _down_links(T, st):
    out = []
    for i, L in enumerate(T.links):
        if L.get("backup"):
            continue
        state, why = st["links"].get(i, ("up", ""))
        if state == "down":
            out.append((i, L, why))
    return out


def _why(T, dev, st):
    """Plain-language reason a device lost the root: the first broken link on its way home."""
    adj = {n: set() for n in T.devices}
    for L in T.links:
        if L.get("backup"):
            continue
        if L["a"] in adj and L["b"] in adj:
            adj[L["a"]].add(L["b"])
            adj[L["b"]].add(L["a"])
    for d in T.devices.values():
        for other in T.devices.values():
            if other is not d and d.get("stack") and d.get("stack") == other.get("stack"):
                adj[d["name"]].add(other["name"])
    prev = {dev: None}
    q = [dev]
    path = None
    while q and not path:
        nxt = []
        for x in q:
            for y in sorted(adj.get(x, ())):
                if y in prev:
                    continue
                prev[y] = x
                if y == T.root:
                    path = [y]
                    while prev[path[-1]] is not None:
                        path.append(prev[path[-1]])
                    break
                nxt.append(y)
            if path:
                break
        q = nxt
    if not path:
        return "no cable to the core in the port mapping"
    path = list(reversed(path))
    broken = _down_links(T, st)
    for k in range(1, len(path)):
        a, b = path[k - 1], path[k]
        for i, L, why in broken:
            if {L["a"], L["b"]} == {a, b}:
                return why
    return "cut off from the core"


def _impact(T, base, sim, ov):
    """What the change set does, measured against the live design."""
    devs_lost = [n for n in T.devices if n in base["reachable"] and n not in sim["reachable"]]
    devs_gain = [n for n in T.devices if n not in base["reachable"] and n in sim["reachable"]]
    hosts_lost = [k for k, up in base["hosts"].items() if up and not sim["hosts"].get(k)]
    hosts_gain = [k for k, up in base["hosts"].items() if not up and sim["hosts"].get(k)]

    def link_json(i, L, why):
        return {"a": L["a"], "ap": L.get("ap"), "b": L["b"], "bp": L.get("bp"),
                "label": L.get("label"), "role": L.get("role"), "why": why}

    links_lost = [link_json(i, L, why) for i, L, why in _down_links(T, sim)
                  if sim["links"].get(i, ("up",))[0] == "down" and base["links"].get(i, ("up",))[0] != "down"]
    links_gain = [link_json(i, L, "") for i, L, why in _down_links(T, base)
                  if base["links"].get(i, ("up",))[0] == "down" and sim["links"].get(i, ("up",))[0] != "down"]

    def site_state(st):
        out = {}
        for key, s in T.sites.items():
            devs = [d for d in T.devices.values() if d["site"] == key]
            if not devs:
                continue
            up = [d for d in devs if d["name"] in st["reachable"]]
            hosts = [h for h in T.hosts if h["site"] == key]
            out[key] = {"key": key, "name": s["name"], "devices": len(devs), "up": len(up),
                        "hosts": len(hosts),
                        "hosts_down": sum(1 for h in hosts if not st["hosts"].get(h["key"]))}
        return out

    sa, sb = site_state(base), site_state(sim)
    sites_lost = [sb[k] for k in sb if sa[k]["up"] > 0 and sb[k]["up"] == 0]
    sites_gain = [sb[k] for k in sb if sa[k]["up"] == 0 and sb[k]["up"] > 0]

    def host_json(k):
        h = T.host_by_key.get(k) or {"name": k, "ip": ""}
        return {"key": k, "name": h["name"], "ip": h.get("ip") or "", "site": h.get("site"),
                "site_name": T.site_name(h.get("site")) if h.get("site") else ""}

    def dev_json(n):
        d = T.devices[n]
        return {"name": n, "site": d["site"], "site_name": T.site_name(d["site"]), "kind": d["kind"],
                "why": _why(T, n, sim) if n in devs_lost else ""}

    plans = []
    for n in devs_lost[:4]:
        p = T.plan(n)
        plans.append({"device": n, "site": p["site"], "site_name": T.site_name(p["site"]),
                      "steps": p["steps"], "no_spare": p["no_spare"], "notes": p["notes"]})

    return {
        "devices_lost": [dev_json(n) for n in sorted(devs_lost)],
        "devices_gained": [{"name": n, "site": T.devices[n]["site"],
                            "site_name": T.site_name(T.devices[n]["site"]),
                            "kind": T.devices[n]["kind"]} for n in sorted(devs_gain)],
        "hosts_lost": [host_json(k) for k in sorted(hosts_lost)],
        "hosts_gained": [host_json(k) for k in sorted(hosts_gain)],
        "links_lost": links_lost,
        "links_gained": links_gain,
        "sites_lost": sites_lost,
        "sites_gained": sites_gain,
        "plans": plans,
    }


def _ports_payload(T, ov):
    """Only the interfaces the change set touches, with their effective state."""
    out = {}
    for dev, ifs in ov.items():
        if dev not in T.devices:
            continue
        for iface, ops in ifs.items():
            mode, vlan, allowed = classify((T.port_index.get((dev, iface)) or {}).get("vlan"))
            st = {"admin": "up", "mode": mode, "vlan": vlan,
                  "allowed": sorted(allowed) if allowed else None}
            if _serial(ops.get("shut")) in ("1", "true", "yes", "down"):
                st["admin"] = "down"
            if ops.get("mode") in ("access", "trunk", "routed"):
                st["mode"] = ops["mode"]
            if _int(ops.get("vlan")) is not None:
                st["vlan"] = _int(ops["vlan"])
            if ops.get("allowed") is not None:
                a = _vlanset(ops["allowed"])
                st["allowed"] = sorted(a) if a else None
            if ops.get("ip") is not None:
                st["ip"] = _serial(ops["ip"])
            if ops.get("desc") is not None:
                st["desc"] = _serial(ops["desc"])
            out.setdefault(dev, {})[iface] = st
    return out


def _label(row):
    op, v = row["op"], _serial(row["value"])
    if op == "shut":
        return "shut down" if v in ("1", "true") else "no shutdown"
    if op == "mode":
        return f"switchport mode {v}"
    if op == "vlan":
        return f"switchport access vlan {v}"
    if op == "allowed":
        return f"switchport trunk allowed vlan {v or 'all'}"
    if op == "ip":
        return f"ip address {v}" if v else "no ip address"
    if op == "desc":
        return f"description {v}"
    return f"{op} {v}"


def build_payload(rows):
    """Evaluate one change set. `rows` is what the browser sent; nothing is kept afterwards."""
    rows = rows or []
    T = topo.TOPO
    if T is None:
        return {"rev": 0, "changes": [], "impact": _empty_impact(), "ports": {},
                "devices": [], "links": [], "hosts": [], "sites": []}
    ov = _index(rows)
    base = evaluate(T, {})
    sim = evaluate(T, ov)
    impact = _impact(T, base, sim, ov)

    # the last edit on its own: what that one command did, against the value it replaced
    last = None
    if rows:
        row = max(rows, key=lambda r: (r["ts"] or "", r["id"]))
        before = {d: {i: dict(o) for i, o in ifs.items()} for d, ifs in ov.items()}
        cell = before.get(row["device"], {}).get(row["iface"], {})
        if row["prev"] is None:
            cell.pop(row["op"], None)
        else:
            cell[row["op"]] = row["prev"]
        prev_ov = {d: {i: o for i, o in ifs.items() if o} for d, ifs in before.items()}
        prev_state = evaluate(T, prev_ov)
        d = _impact(T, prev_state, sim, ov)
        last = {"row": row, "label": _label(row), "device": row["device"], "iface": row["iface"],
                "impact": {k: d[k] for k in ("devices_lost", "devices_gained", "hosts_lost",
                                             "hosts_gained", "links_lost", "links_gained",
                                             "sites_lost", "sites_gained")}}

    changes = [{**r, "label": _label(r)} for r in rows]
    # every link with a changed port on either end, so the chart shows the server's verdict
    # for those links instead of guessing from its own copy of the config
    touched = {(d, i) for d, ifs in ov.items() for i in ifs}
    link_states = {}
    for i, L in enumerate(T.links):
        if L.get("backup"):
            continue
        if (L["a"], L.get("ap")) in touched or (L["b"], L.get("bp")) in touched:
            st, _why_ = sim["links"].get(i, ("up", ""))
            a, ap, b, bp = L["a"], L.get("ap"), L["b"], L.get("bp")
            # both orders: a view may hold the two ends the other way round
            link_states[f"{a}|{ap}|{b}|{bp}"] = st
            link_states[f"{b}|{bp}|{a}|{ap}"] = st
    return {
        "rev": len(rows),
        "changes": changes,
        "impact": impact,
        "last": last,
        "ports": _ports_payload(T, ov),
        "link_states": link_states,
        # overlay for the views: what the change set took away, relative to the live design
        "devices": [d["name"] for d in impact["devices_lost"]],
        "links": [[x["a"], x["ap"], x["b"], x["bp"]] for x in impact["links_lost"]],
        "hosts": [h["key"] for h in impact["hosts_lost"]],
        "sites": [s["key"] for s in impact["sites_lost"]],
        "gained_devices": [d["name"] for d in impact["devices_gained"]],
        "gained_hosts": [h["key"] for h in impact["hosts_gained"]],
    }


def _empty_impact():
    return {k: [] for k in ("devices_lost", "devices_gained", "hosts_lost", "hosts_gained",
                            "links_lost", "links_gained", "sites_lost", "sites_gained", "plans")}


# ---------------------------------------------------------------- reading the change set
def _clean(dev, iface, op, value):
    if op not in OPS:
        raise ValueError(f"unknown change {op!r}")
    v = "" if value is None else str(value).strip()
    if len(v) > 200:
        raise ValueError("value is too long")
    if op == "shut":
        v = "1" if v in ("1", "true", "yes", "down", "shut", "shutdown") else "0"
    elif op == "mode":
        if v not in ("access", "trunk", "routed"):
            raise ValueError("mode must be access, trunk or routed")
    elif op == "vlan":
        n = _int(v)
        if n is None or not 1 <= n <= 4094:
            raise ValueError("vlan must be 1..4094")
        v = str(n)
    elif op == "allowed":
        if v.lower() in ("", "all", "*"):
            v = "all"
        elif _vlanset(v) is None:
            raise ValueError("allowed list must look like 100,200 or 100-110")
    elif op == "ip":
        if v and not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}(/\d{1,2})?", v):
            raise ValueError("ip address must look like 10.0.0.1/24")
    elif op == "desc":
        v = v[:200]
    return v


def parse(changes, user=""):
    """Check a change set sent by the console and return it as rows.

    The browser holds the change set and sends it with every request; this only makes sure it
    names real devices and interfaces and carries values this build understands. Nothing is
    stored, so the same set is evaluated from scratch on every request.
    """
    T = topo.TOPO
    if T is None:
        raise ValueError("the topology is not loaded yet")
    if changes is None:
        return []
    if not isinstance(changes, list):
        raise ValueError("changes must be a list")
    if len(changes) > MAX_CHANGES:
        raise ValueError("the change set is too large")
    per_dev = {}
    out = []
    for r in changes:
        if not isinstance(r, dict):
            raise ValueError("each change must be an object")
        device = str(r.get("device") or "").strip()
        iface = str(r.get("iface") or "").strip()
        op = str(r.get("op") or "").strip()
        if device not in T.devices:
            raise ValueError(f"{device or 'a change'} names a device that is not in the topology")
        if not iface or len(iface) > 40:
            raise ValueError("bad interface name")
        known = {p["p"] for p in T.devices[device]["ports"]}
        if iface not in known and not VIRTUAL_IF.match(iface):
            raise ValueError(f"{iface} is not an interface of {device}")
        per_dev[device] = per_dev.get(device, 0) + 1
        if per_dev[device] > MAX_IFACES * len(OPS):
            raise ValueError(f"too many changes on {device}")
        prev = r.get("prev")
        prev = None if prev is None else str(prev)[:200]
        try:
            rid = int(r.get("id") or 0)
        except (TypeError, ValueError):
            rid = 0
        ts = str(r.get("ts") or "")[:40]
        out.append({"id": rid, "device": device, "iface": iface, "op": op,
                    "value": _clean(device, iface, op, r.get("value")),
                    "prev": prev, "user": str(r.get("user") or user or "")[:64], "ts": ts})
    return out


# ---------------------------------------------------------------- the printable report
def _esc(s):
    return html.escape(str(s if s is not None else ""))


def _name_list(items, key="name", empty="none"):
    if not items:
        return f'<p class="none">{empty}</p>'
    return '<ul class="names">' + "".join(f"<li>{_esc(x[key])}</li>" for x in items) + "</ul>"



def _narrative(p):
    """What happened, in the plain sentences that open the report."""
    imp, ch = p["impact"], p["changes"]

    def pl(v, one, many):
        return f"{v} {one if v == 1 else many}"

    def names(items, key="name", limit=3):
        got = [str(x[key]) for x in items]
        if not got:
            return ""
        return ", ".join(got[:limit]) + (f" and {len(got) - limit} more" if len(got) > limit else "")

    if not ch:
        return ["Nothing is simulated: this is the live design of the network."]

    out = []
    devs = {c["device"] for c in ch}
    acts = [f"{c['device']} {c['iface']} ({c['label']})" for c in ch]
    out.append(
        f"{pl(len(ch), 'change', 'changes')} on {pl(len(devs), 'device', 'devices')} in the console: "
        + "; ".join(acts[:3])
        + (f"; and {len(acts) - 3} more" if len(acts) > 3 else "")
        + "."
    )

    for s_ in imp["sites_lost"]:
        out.append(
            f"{s_['name']} is isolated: all {pl(s_['devices'], 'device', 'devices')} at the site are cut off "
            f"and {pl(s_['hosts_down'], 'host', 'hosts')} there lose their path."
        )
    lost = imp["devices_lost"]
    if lost:
        why = lost[0].get("why") or ""
        out.append(
            f"Cut off from the core: {names(lost)}."
            + (f" {lost[0]['name']} loses the network: {why}." if why else "")
        )
    if imp["links_lost"]:
        lk = imp["links_lost"]
        first = f"{lk[0]['a']} {lk[0]['ap']} to {lk[0]['b']} {lk[0]['bp']}"
        out.append(
            f"{pl(len(lk), 'link', 'links')} go down: {first}"
            + (f" and {len(lk) - 1} more." if len(lk) > 1 else ".")
        )
    if imp["hosts_lost"]:
        out.append(f"{pl(len(imp['hosts_lost']), 'host', 'hosts')} lose their path: {names(imp['hosts_lost'])}.")
    if not (lost or imp["links_lost"] or imp["hosts_lost"] or imp["sites_lost"]):
        out.append("Nothing loses the network: every device and host keeps its path.")
    if imp["devices_gained"] or imp["hosts_gained"]:
        out.append(
            f"Coming back against the live network: {names(imp['devices_gained'] + imp['hosts_gained'])}."
        )
    for plan in imp["plans"]:
        if plan["steps"]:
            out.append(
                f"To restore {plan['device']} at {plan['site_name']}, "
                f"{pl(len(plan['steps']), 'cable move', 'cable moves')} bring it back: see the cable plan below."
            )
        else:
            out.append(
                f"{plan['device']} at {plan['site_name']} has no spare port, so no cable can be moved: "
                "it stays down until the change is reverted."
            )
    out.append(
        "Nothing was pushed to a device and nothing was stored: close this tab and the network is as it was."
    )
    return out


def report_html(rows):
    p = build_payload(rows)
    imp = p["impact"]
    T = topo.TOPO
    when = dt.datetime.now(dt.timezone.utc).astimezone().strftime("%d %b %Y, %H:%M")
    users = sorted({c["user"] or "" for c in p["changes"]} - {""})

    def n(v, one, many):
        return f"{v} {one if v == 1 else many}"

    lost_bits = [
        n(len(imp["devices_lost"]), "device", "devices") + " cut off",
        n(len(imp["hosts_lost"]), "host", "hosts") + " unreachable",
        n(len(imp["links_lost"]), "link", "links") + " down",
        n(len(imp["sites_lost"]), "site", "sites") + " offline",
    ]
    gain_bits = [
        n(len(imp["devices_gained"]), "device", "devices") + " back",
        n(len(imp["hosts_gained"]), "host", "hosts") + " reachable again",
        n(len(imp["links_gained"]), "link", "links") + " restored",
        n(len(imp["sites_gained"]), "site", "sites") + " online again",
    ]

    change_rows = "".join(
        f'<tr><td>{i + 1}</td><td class="mono">{_esc(c["device"])}</td><td class="mono">{_esc(c["iface"])}</td>'
        f'<td>{_esc(c["label"])}</td><td class="muted">{_esc(c["user"] or "")}</td></tr>'
        for i, c in enumerate(p["changes"])) or '<tr><td colspan="5" class="none">No change</td></tr>'

    def dev_rows(items):
        return "".join(f'<tr><td>{_esc(d["name"])}</td><td>{_esc(d["site_name"])}</td>'
                       f'<td class="muted">{_esc(d.get("why") or "")}</td></tr>' for d in items)

    def host_rows(items):
        return "".join(f'<tr><td>{_esc(h["name"])}</td><td class="mono">{_esc(h["ip"])}</td>'
                       f'<td>{_esc(h["site_name"])}</td></tr>' for h in items)

    def link_rows(items):
        return "".join(f'<tr><td>{_esc(x["a"])} <span class="mono">{_esc(x["ap"])}</span></td>'
                       f'<td>{_esc(x["b"])} <span class="mono">{_esc(x["bp"])}</span></td>'
                       f'<td class="muted">{_esc(x.get("label") or "")}</td></tr>' for x in items)

    plans = ""
    for pl in imp["plans"]:
        if pl["steps"]:
            body = ('<table class="plan"><tr><th>#</th><th>Move</th><th>To</th><th>Cable</th><th>KNC</th></tr>' +
                    "".join(f'<tr><td>{i + 1}</td><td>{_esc(s["from_dev"])} <span class="mono">{_esc(s["from_port"])}</span></td>'
                            f'<td>{_esc(s["to_dev"])} <span class="mono">{_esc(s["to_port"])}</span></td>'
                            f'<td>{_esc(s.get("label") or "")}</td><td>{_esc(s.get("knc") or "")}</td></tr>'
                            for i, s in enumerate(pl["steps"])) + "</table>")
        else:
            body = ('<p class="none">No backup port at this site: nothing can be moved. The cables below stay down '
                    'until the device is back.</p><ul class="names">' +
                    "".join(f'<li>{_esc(x["port"])} &rarr; {_esc(x["peer"])} <span class="muted">{_esc(x.get("label") or "")}</span></li>'
                            for x in pl["no_spare"]) + "</ul>")
        notes = "".join(f"<p>{_esc(x)}</p>" for x in pl["notes"])
        plans += f'<div class="planblk"><h3>{_esc(pl["device"])} <span class="muted">{_esc(pl["site_name"])}</span></h3>{body}{notes}</div>'

    sites = "".join(f'<tr><td>{_esc(s["name"])}</td><td>{s["up"]} of {s["devices"]} devices up</td>'
                    f'<td>{s["hosts_down"]} of {s["hosts"]} hosts down</td></tr>' for s in imp["sites_lost"])
    what = "".join(f"<li>{_esc(x)}</li>" for x in _narrative(p))

    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>VTS Monitor · simulated change report</title>
<style>
  :root {{ --ink:#15202b; --muted:#66727f; --line:#d8dee6; --sim:#b26a00; --bad:#c0392b; --ok:#1e7a46; }}
  * {{ box-sizing: border-box; }}
  body {{ margin:0; padding:26px 30px 40px; background:#fff; color:var(--ink);
         font:13px/1.45 "Segoe UI", system-ui, -apple-system, "Noto Sans", sans-serif; }}
  h1 {{ font-size:19px; margin:0 0 2px; letter-spacing:.2px; }}
  h2 {{ font-size:13px; text-transform:uppercase; letter-spacing:.09em; color:var(--muted);
        margin:22px 0 7px; border-bottom:1px solid var(--line); padding-bottom:4px; }}
  h3 {{ font-size:13px; margin:12px 0 5px; }}
  .sub {{ color:var(--muted); font-size:12px; }}
  .simtag {{ display:inline-block; border:1px solid var(--sim); color:var(--sim); border-radius:3px;
             padding:1px 7px; font-size:10.5px; letter-spacing:.08em; text-transform:uppercase; font-weight:600; }}
  .head {{ display:flex; justify-content:space-between; align-items:flex-start; gap:16px;
           border-bottom:2px solid var(--ink); padding-bottom:10px; padding-right:118px; }}
  .what {{ margin:6px 0 4px; padding-left:18px; }}
  .what li {{ margin:0 0 4px; }}
  .sum {{ display:flex; gap:26px; margin:12px 0 0; }}
  .sum div {{ border-left:3px solid var(--line); padding-left:9px; }}
  .sum .bad {{ border-color:var(--bad); }} .sum .ok {{ border-color:var(--ok); }}
  .sum b {{ display:block; font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); font-weight:600; }}
  table {{ border-collapse:collapse; width:100%; margin:4px 0 2px; }}
  th {{ text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted);
        border-bottom:1px solid var(--line); padding:3px 8px 3px 0; font-weight:600; }}
  td {{ padding:3px 8px 3px 0; border-bottom:1px solid #eef1f5; vertical-align:top; }}
  .mono {{ font-family:"Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace; font-size:12px; }}
  .muted {{ color:var(--muted); }}
  .names {{ columns:3; column-gap:20px; margin:3px 0 0; padding-left:16px; }}
  .names li {{ break-inside:avoid; }}
  .none {{ color:var(--muted); font-style:italic; margin:3px 0 0; }}
  .two {{ display:flex; gap:26px; }}
  .two > div {{ flex:1; min-width:0; }}
  .planblk {{ border:1px solid var(--line); border-radius:4px; padding:8px 10px; margin:8px 0; }}
  .foot {{ margin-top:22px; border-top:1px solid var(--line); padding-top:8px; color:var(--muted); font-size:11.5px; }}
  .print {{ position:fixed; top:14px; right:16px; }}
  .print button {{ font:inherit; padding:6px 14px; border-radius:4px; border:1px solid var(--line); background:#f4f6f8; cursor:pointer; }}
  @page {{ size:A4; margin:12mm; }}
  @media print {{ body {{ padding:0; font-size:11.5px; }} .print {{ display:none; }}
    h2 {{ margin:14px 0 5px; }} table {{ page-break-inside:auto; }} tr {{ page-break-inside:avoid; }} }}
</style></head>
<body>
<div class="print no-print"><button onclick="window.print()">Print</button></div>
<div class="head">
  <div>
    <h1>Suez Canal VTS · simulated change report</h1>
    <div class="sub">{_esc(when)} · {len(p["changes"])} change{"s" if len(p["changes"]) != 1 else ""} on
      {len({c["device"] for c in p["changes"]})} device{"s" if len({c["device"] for c in p["changes"]}) != 1 else ""}
      · by {_esc(", ".join(users) or "—")}</div>
  </div>
  <div class="simtag">Simulated · nothing was sent to a device</div>
</div>

<h2>What happened</h2>
<ul class="what">{what}</ul>
<div class="sum">
  <div class="bad"><b>Lost</b>{", ".join(lost_bits)}</div>
  <div class="ok"><b>Gained</b>{", ".join(gain_bits)}</div>
</div>

<h2>What changed</h2>
<table><tr><th>#</th><th>Device</th><th>Interface</th><th>Change</th><th>By</th></tr>{change_rows}</table>

<div class="two">
  <div>
    <h2>Cut off from the network ({len(imp["devices_lost"])})</h2>
    {f'<table><tr><th>Device</th><th>Site</th><th>Why</th></tr>{dev_rows(imp["devices_lost"])}</table>' if imp["devices_lost"] else '<p class="none">No device loses the network.</p>'}
    <h2>Hosts unreachable ({len(imp["hosts_lost"])})</h2>
    {f'<table><tr><th>Host</th><th>IP</th><th>Site</th></tr>{host_rows(imp["hosts_lost"])}</table>' if imp["hosts_lost"] else '<p class="none">No host loses its path.</p>'}
  </div>
  <div>
    <h2>Links down ({len(imp["links_lost"])})</h2>
    {f'<table><tr><th>End A</th><th>End B</th><th>Cable</th></tr>{link_rows(imp["links_lost"])}</table>' if imp["links_lost"] else '<p class="none">No link goes down.</p>'}
    <h2>Sites offline ({len(imp["sites_lost"])})</h2>
    {f'<table><tr><th>Site</th><th>Devices</th><th>Hosts</th></tr>{sites}</table>' if imp["sites_lost"] else '<p class="none">No site loses all its devices.</p>'}
    <h2>Gained</h2>
    <p class="sub">{_esc(", ".join(gain_bits))}.</p>
    {_name_list(imp["devices_gained"] + [{"name": h["name"]} for h in imp["hosts_gained"]], empty="Nothing comes back: the change set takes nothing away from the live network that is already down.") if (imp["devices_gained"] or imp["hosts_gained"]) else '<p class="none">Nothing is restored: the live network has no outage for this change set to cancel.</p>'}
  </div>
</div>

<h2>Cable plan for the isolated devices</h2>
{plans or '<p class="none">No device is isolated, so no cable plan is needed.</p>'}

<div class="foot">
  This is a simulation, made in the console and evaluated against the port mapping. The change set
  lives only in the browser tab that made it and is not written to the monitor database. No
  configuration was pushed to any device, no poller value was altered, and no problem, incident or
  alert was raised from it.
</div>
</body></html>"""
