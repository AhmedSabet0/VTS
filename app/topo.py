"""Topology: devices, ports, links and hosts from topology.json, plus the graph logic
(who is cut off by a failure, which failure is the real cause, and the cable-move plan)."""

import functools
import json
import os
import re

from . import config

WEB3D = os.path.realpath(os.path.join(config.WEB_DIR, "..", "web3d"))


@functools.lru_cache(maxsize=1)
def ip_list():
    """The IP list, name -> its row. It also has the virtual machines, which no port leads to."""
    try:
        with open(os.path.join(WEB3D, "data", "network-data.js"), encoding="utf-8") as f:
            text = f.read()
        return json.loads(text[text.index("{"):].rstrip().rstrip(";"))["ip"]
    except (OSError, ValueError, KeyError):
        return {}


def one_each(links):
    """Every link once, with the port names the devices use.

    The port mapping writes a fibre port as "G1/1/1 (SFP)" from the far side and as "G1/1/1" on the
    device itself, so a link between two such ports was in the list twice, once with a port name no
    device has."""
    out, seen = [], set()
    for L in links:
        L = {**L, "ap": re.sub(r"\s*\(SFP\)$", "", str(L["ap"] or "")), "bp": re.sub(r"\s*\(SFP\)$", "", str(L["bp"] or ""))}
        key = tuple(sorted([(L["a"], L["ap"]), (L["b"], L["bp"])]))
        if key not in seen:
            seen.add(key)
            out.append(L)
    return out


class Topology:
    def __init__(self, data):
        self.data = data
        self.root = data.get("root")
        self.sites = {s["key"]: s for s in data["sites"]}
        self.devices = {d["name"]: d for d in data["devices"]}
        self.links = data["links"] = one_each(data["links"])
        self.hosts = data["hosts"]
        for h in self.hosts:
            h["key"] = f'{h["name"]}|{h["ip"] or ""}'
        self.host_by_key = {h["key"]: h for h in self.hosts}
        self.port_index = {}
        for d in self.devices.values():
            for p in d["ports"]:
                self.port_index[(d["name"], p["p"])] = p
        # adjacency over active links, plus stack members and HA pairs (internal links)
        self.adj = {n: set() for n in self.devices}
        for L in self.links:
            if L["a"] in self.adj and L["b"] in self.adj:
                self.adj[L["a"]].add(L["b"])
                self.adj[L["b"]].add(L["a"])
        for d in self.devices.values():
            for other in self.devices.values():
                if other is d:
                    continue
                if d.get("stack") and d.get("stack") == other.get("stack"):
                    self.adj[d["name"]].add(other["name"])
        # poll groups: one SNMP/ICMP target per management IP (stack members share one)
        self.poll_groups = {}
        for d in self.devices.values():
            gid = d.get("stack") or d["name"]
            if d["kind"] == "fw" and d.get("ha_secondary") and d.get("ha_peer"):
                gid = d["ha_peer"]
            self.poll_groups.setdefault(gid, []).append(d["name"])

    def group_of(self, name):
        d = self.devices[name]
        if d.get("stack"):
            return d["stack"]
        if d["kind"] == "fw" and d.get("ha_secondary") and d.get("ha_peer"):
            return d["ha_peer"]
        return name

    def site_name(self, key):
        s = self.sites.get(key)
        return s["name"] if s else key

    # ---------- reachability ----------
    def reach(self, down, extra=()):
        """Devices still connected to the root when the devices in `down` are gone."""
        adj = {n: set(v) for n, v in self.adj.items()}
        for a, b in extra:
            adj.setdefault(a, set()).add(b)
            adj.setdefault(b, set()).add(a)
        roots = [self.root] + [n for n, d in self.devices.items()
                               if self.root and d.get("stack") and d.get("stack") == self.devices[self.root].get("stack")]
        roots = [r for r in roots if r in adj and r not in down]
        seen = set(roots)
        stack = list(roots)
        while stack:
            x = stack.pop()
            for y in adj.get(x, ()):
                if y not in seen and y not in down:
                    seen.add(y)
                    stack.append(y)
        return seen

    def causes(self, down):
        """For a set of down devices, split them into root causes and the ones they cut off.
        Returns {device: cause_device_or_None}. None means the device itself is the cause."""
        down = set(down)
        if not down:
            return {}
        up_reach = self.reach(down)
        out = {}
        for n in down:
            # a down device next to something still reachable failed by itself
            if any(nb in up_reach for nb in self.adj.get(n, ())) or n == self.root:
                out[n] = None
        # the rest are behind a failed device: walk from the causes through down devices
        for n in down:
            if n in out:
                continue
            best = None
            seen, frontier = {n}, [n]
            while frontier and not best:
                nxt = []
                for x in frontier:
                    for y in self.adj.get(x, ()):
                        if y in seen:
                            continue
                        seen.add(y)
                        if y in out and out[y] is None:
                            best = y
                            break
                        if y in down:
                            nxt.append(y)
                    if best:
                        break
                frontier = nxt
            out[n] = best or None
        return out

    # ---------- paths and links (log analysis) ----------
    def link_between(self, a, b):
        for L in self.links:
            if (L["a"], L["b"]) in ((a, b), (b, a)):
                return L
        return None

    def links_of(self, name):
        return [L for L in self.links if name in (L["a"], L["b"])]

    def path(self, src, dst, avoid=()):
        """Shortest device path between two devices (or site keys) over active links."""
        def pick(x):
            if x in self.devices:
                return [x]
            cands = [n for n, d in self.devices.items() if d["site"] == x]
            routers = [n for n in cands if self.devices[n]["kind"] == "router"]
            return routers or cands
        starts, goals = pick(src), set(pick(dst))
        if not starts or not goals:
            return []
        prev = {s: None for s in starts}
        frontier = list(starts)
        while frontier:
            nxt = []
            for x in frontier:
                if x in goals:
                    out = [x]
                    while prev[out[-1]] is not None:
                        out.append(prev[out[-1]])
                    return list(reversed(out))
                for y in sorted(self.adj.get(x, ())):
                    if y not in prev and y not in avoid:
                        prev[y] = x
                        nxt.append(y)
            frontier = nxt
        return []

    def cut_by_link(self, a, b):
        """Devices that lose the root when the cable(s) between a and b are gone."""
        adj = {n: set(v) for n, v in self.adj.items()}
        others = [L for L in self.links if (L["a"], L["b"]) in ((a, b), (b, a))]
        if others:
            adj[a].discard(b)
            adj[b].discard(a)
        saved, self.adj = self.adj, adj
        try:
            alive = self.reach(set())
        finally:
            self.adj = saved
        return sorted(n for n in self.devices if n not in alive and n in self.reach(set()))

    def port_for(self, dev, ifname):
        """Port-mapping name for an interface name seen in a log (GigabitEthernet1/0/5 -> G1/0/5)."""
        d = self.devices.get(dev)
        if not d or not ifname:
            return None
        t, nums = norm_if(ifname)
        if not nums:
            return None
        same = [p["p"] for p in d["ports"] if norm_if(p["p"]) == (t, nums)]
        if len(same) == 1:
            return same[0]
        same = [p["p"] for p in d["ports"] if norm_if(p["p"])[1] == nums]
        if len(same) == 1:
            return same[0]
        last = nums.split("/")[-1]
        same = [p["p"] for p in d["ports"] if norm_if(p["p"])[1].split("/")[-1] == last]
        return same[0] if len(same) == 1 else None

    def member_for(self, group, ifname):
        """Stack member that owns an interface (Gi2/0/5 -> member 2)."""
        members = self.poll_groups.get(group, [group])
        if len(members) == 1:
            return members[0]
        nums = norm_if(ifname)[1].split("/") if ifname else []
        if len(nums) >= 3:
            for m in members:
                if str(self.devices[m].get("stack_member")) == nums[0]:
                    return m
        return members[0]

    # ---------- cable plan ----------
    def plan(self, dead):
        """What one failed device cuts off, and which cables to move where."""
        D = self.devices[dead]
        cands = [d for d in self.devices.values()
                 if d["site"] == D["site"] and d["name"] != dead and d["kind"] == D["kind"]]
        used, steps, no_spare, extra = set(), [], [], []
        tail = lambda x: re.sub(r"^G[12]/", "", str(x))
        for p in D["ports"]:
            if p.get("st") != "Active" or not p.get("dst"):
                continue
            pe = re.escape(str(p["p"]))
            in_note = re.compile(r"(^|[^\d/])" + pe + r"(?![\d/])")
            hit = None
            for c in cands:
                for r in c["ports"]:
                    key = (c["name"], r["p"])
                    if (r.get("st") == "Backup" and r.get("dst") == p["dst"] and key not in used
                            and (in_note.search(str(r.get("note") or "")) or tail(r["p"]) == tail(p["p"]))):
                        hit = (c, r)
                        used.add(key)
                        break
                if hit:
                    break
            if hit:
                c, r = hit
                far_new = r.get("dp") if r.get("dp") and r.get("dp") != p.get("dp") else None
                extra_note = ""
                if re.search(r"Needs|SFP module", str(r.get("note") or ""), re.I):
                    extra_note = re.sub(r"^Backup of[^.]*\.\s*", "", str(r["note"]))
                steps.append({
                    "from_dev": dead, "from_port": p["p"], "to_dev": c["name"], "to_port": r["p"],
                    "peer": p["dst"], "peer_port": p.get("dp"), "far_new": far_new,
                    "label": p.get("label"), "knc": p.get("knc"), "role": p.get("role"),
                    "vlan": p.get("vlan"), "note": extra_note,
                })
                if p["dst"] in self.devices:
                    extra.append((c["name"], p["dst"]))
            else:
                no_spare.append({"port": p["p"], "peer": p["dst"], "peer_port": p.get("dp"),
                                 "label": p.get("label"), "role": p.get("role")})
        r0 = self.reach({dead})
        r1 = self.reach({dead}, extra)
        iso_now = sorted(n for n in self.devices if n != dead and n not in r0)
        iso_after = sorted(n for n in iso_now if n not in r1)
        moved = {(s["peer"]) for s in steps}

        def host_ok(h, reach_set, use_moves):
            for c in h["conns"]:
                p = self.port_index.get((c["dev"], c["port"]), {})
                if c["dev"] != dead and c["dev"] in reach_set and p.get("st") == "Active":
                    return True
            return use_moves and h["name"] in moved
        hosts_now = [h["name"] for h in self.hosts if any(c["dev"] == dead for c in h["conns"]) and not host_ok(h, r0, False)]
        hosts_now += [h["name"] for h in self.hosts if h["name"] not in hosts_now and not host_ok(h, r0, False)
                      and any(c["dev"] in iso_now for c in h["conns"])]
        hosts_after = [n for n in hosts_now if not host_ok(next(h for h in self.hosts if h["name"] == n), r1, True)]
        routers = [d for d in self.devices.values() if d["site"] == D["site"] and d["kind"] == "router"]
        notes = []
        if D["kind"] == "router" and len(routers) == 1:
            notes.append("Single WAN edge at this site: the site is off the SD-WAN until the router is back. "
                         "Devices on the local switch still see each other.")
        if D["kind"] == "router" and len(routers) > 1:
            notes.append("The other edge router at this site keeps the WAN up. No cable move is needed for the WAN.")
        if D["kind"] == "fw" and D.get("ha_peer"):
            notes.append("HA pair: the standby firewall takes over automatically. Check that it became primary.")
        if D.get("stack"):
            notes.append("Stack member: the other member keeps running. Move the cables below to the matching "
                         "backup ports, which are already configured the same way.")
        return {
            "device": dead, "site": D["site"], "kind": D["kind"],
            "steps": steps, "no_spare": no_spare,
            "isolated_now": iso_now, "isolated_after": iso_after,
            "hosts_down_now": sorted(set(hosts_now)), "hosts_down_after": sorted(set(hosts_after)),
            "notes": notes,
        }


# ---------- interface name matching ----------
_TYPE = [
    (r"^(tengigabitethernet|te|tengig)", "te"),
    (r"^(twentyfivegige|twe)", "twe"),
    (r"^(fortygigabitethernet|fo)", "fo"),
    (r"^(gigabitethernet|gi|ge|g)", "g"),
    (r"^(fastethernet|fa)", "fa"),
    (r"^(port)", "port"),
    (r"^(ethernet|eth|e)", "e"),
    (r"^(wan)", "wan"),
    (r"^(mgmt)", "mgmt"),
    (r"^(ha)", "ha"),
]


def norm_if(name):
    s = str(name or "").strip().lower().replace(" ", "")
    typ = ""
    for pat, t in _TYPE:
        m = re.match(pat, s)
        if m:
            typ, s = t, s[m.end():]
            break
    nums = re.findall(r"\d+", s)
    return typ, "/".join(nums)


def match_ports(topo_ports, if_names, overrides=None):
    """Map port-mapping names to ifIndex. topo_ports: list of names. if_names: {ifIndex: ifName}."""
    overrides = overrides or {}
    by_name = {v.lower(): k for k, v in if_names.items()}
    exact, nums_only, last = {}, {}, {}
    for idx, n in if_names.items():
        t, nums = norm_if(n)
        exact.setdefault((t, nums), []).append(idx)
        nums_only.setdefault(nums, []).append(idx)
        if nums:
            last.setdefault(nums.split("/")[-1], []).append(idx)
    out = {}
    for p in topo_ports:
        if p in overrides and overrides[p]:
            idx = by_name.get(str(overrides[p]).lower())
            if idx is not None:
                out[p] = idx
            continue
        t, nums = norm_if(p)
        cand = exact.get((t, nums)) or []
        if len(cand) != 1:
            cand = nums_only.get(nums) or []
        if len(cand) != 1 and nums:
            c2 = last.get(nums.split("/")[-1]) or []
            # C1300: mapping says G0/7, device says gi1/0/7. Use the last number when it is unique.
            cand = c2 if len(c2) == 1 else cand
        if len(cand) == 1:
            out[p] = cand[0]
    return out


TOPO = None


def load():
    global TOPO
    with open(config.TOPOLOGY_FILE, encoding="utf-8") as fh:
        TOPO = Topology(json.load(fh))
    return TOPO
