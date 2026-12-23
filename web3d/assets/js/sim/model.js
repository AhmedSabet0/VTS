/* The network the simulator runs: the chart's own devices, cables, hosts and console
   configuration, compiled into the plain description engine.js works on.

   Nothing is typed in here twice. Cables and VLANs come from the port mapping, addresses and
   routing from the console configuration (which the CLI edits) and the LLD, gateways from the IP
   list. Whatever had to be inferred is kept in `notes`, so the page can say so. */
"use strict";

const NETMODEL = (() => {
  const E = NetEngine;
  const own = (d) => (d && d.twin && !d.primary && d.kind !== "fw" ? d.twin : d);
  const cfgOf = (d) => (d.cfg ? d.cfg : d.twin && d.twin.cfg ? d.twin.cfg : null);
  const nid = (d) => (d.conns ? d.id : own(d).name);
  const cleanPort = (p) => String(p || "").replace(/ \(SFP\)$/, "").trim();
  const vlist = (v) => {
    const out = [];
    for (const m of String(v == null ? "" : v).matchAll(/\d+/g)) if (+m[0] < 4095) out.push(+m[0]);
    return out;
  };
  const lenOf = (mask) => {
    const n = mask ? E.ip2n(mask).toString(2).split("1").length - 1 : 24;
    return n || 24;
  };
  const split = (c) => {
    const [ip, l] = String(c).split("/");
    return { ip, len: +(l || 32) };
  };
  const media = (row) => {
    const t = `${(row && row.link) || ""}`;
    return /fib|sfp|opt/i.test(t) ? "fiber" : "copper";
  };

  /* OSPF facts of the DC edges, from the LLD rows of the console model */
  const ospfRow = (name, key) => {
    for (const b of LDC[name] || [])
      for (const r of b[3])
        if (cleanPort(r[0]).replace(/^Gi/, "G") === key) {
          const m = /OSPF (\d+)(?: cost (\d+))?/.exec(r[2] || "");
          if (m) return { cost: m[2] ? +m[2] : 1 };
          return null;
        }
    return null;
  };

  function build() {
    const nodes = new Map(),
      cables = [],
      notes = [];
    const net = Object.values(devs).filter((d) => !d.hidden && !["X-SSB", "X-ADM"].includes(d.site.key));

    /* ---- nodes: a stack is one node, an HA pair is two */
    for (const d of net) {
      const id = nid(d);
      let n = nodes.get(id);
      if (!n) {
        const cfg = cfgOf(d);
        n = {
          id,
          kind: d.kind === "router" || (d.ghost && /-CE\d/.test(d.name)) ? "router" : d.kind === "fw" ? "fw" : d.kind === "ext" ? "host" : "switch",
          role: d.kind,
          site: d.site.key,
          dev: d,
          ports: [],
          ifs: [],
          routes: [],
          ospf: [],
          lags: {},
          cfg,
        };
        if (n.kind === "switch") {
          n.sw = {};
          n.vlans = cfg ? new Set(cfg.vlans.keys()) : new Set([1]);
          if (d.twin) n.members = [d.name, d.twin.name];
        }
        if (d.kind === "fw" && d.twin) {
          n.ha = { primary: !!d.primary, peer: d.twin.name };
          n.macKey = d.site.key + "-FW";
        }
        nodes.set(id, n);
      }
      const seen = new Set();
      for (const p of d.ports) {
        const pid = cleanPort(p.p);
        if (seen.has(pid)) continue;
        seen.add(pid);
        const i = n.cfg ? n.cfg.ifs.get(portKey(n, pid)) : null;
        n.ports.push({ id: pid, member: n.members ? d.name : null, shut: !!(i && i.shut), row: p });
        if (n.sw && i)
          n.sw[pid] = i.mode === "routed" ? { mode: "routed" } : i.mode === "trunk" ? { mode: "trunk", allowed: i.allowed == null ? "all" : i.allowed } : { mode: "access", vlan: i.vlan };
      }
    }

    /* ---- cables between devices */
    const portOf = (d, p) => {
      const n = nodes.get(nid(d)),
        id = cleanPort(p);
      if (n && !n.ports.some((x) => x.id === id)) n.ports.push({ id, member: n.members ? d.name : null, shut: false, row: null });
      return id;
    };
    for (const L of links) {
      if (!nodes.has(nid(L.a)) || !nodes.has(nid(L.b))) continue;
      const pa = portOf(L.a, L.pa);
      let pb = L.pb && !/^TBC/.test(L.pb) ? portOf(L.b, L.pb) : null;
      if (!pb) pb = portOf(L.b, L.b.kind === "ext" ? "SHDSL " + L.a.site.title.split(" ")[0] : "?" + pa);
      cables.push({
        id: `${L.a.name}|${pa}~${L.b.name}|${pb}`,
        a: [nid(L.a), pa],
        b: [nid(L.b), pb],
        da: L.a.name,
        db: L.b.name,
        backup: !!L.backup,
        cls: L.cls,
        media: media(L.row),
        label: L.row.label || "",
        role: L.row.role || "",
        note: L.row.note || "",
        link: L,
      });
    }

    /* ---- hosts: one node each, a second card is a team, a trunk is one interface per VLAN */
    const siteNets = new Map(); // "site|a.b.c" -> vlan
    for (const k in DATA.ip) {
      const r = DATA.ip[k];
      if (r.ip && r.vlan != null) siteNets.set(r.site + "|" + r.ip.split(".").slice(0, 3).join("."), r.vlan);
    }
    /* the gateway of each VLAN at each site, for the hosts the IP list gives none */
    const siteGw = new Map();
    for (const k in DATA.ip) {
      const r = DATA.ip[k];
      if (r.gw && r.vlan != null) siteGw.set(r.site + "|" + r.vlan, r.gw);
    }
    const phys = new Set(eps.map((e) => e.name));
    const vmTaken = new Set();
    for (const e of eps) {
      const act = e.conns.filter((c) => c.port.st === "Active"),
        spare = e.conns.filter((c) => c.port.st === "Backup");
      const names = act.length ? act.map((c, i) => "Eth" + (i + 1)) : ["Eth1"];
      const nic = names.length > 1 ? "team" : names[0];
      const n = {
        id: e.id,
        kind: "host",
        role: "host",
        site: e.site.key,
        ep: e,
        ports: names.map((id) => ({ id })),
        ifs: [],
        routes: [],
        lags: names.length > 1 ? { team: names } : {},
        alias: [],
        ospf: [],
      };
      const rec = e.rec || {};
      const row = (act[0] || spare[0] || {}).port || {};
      const tr = /trunk/i.test(String(row.vlan || ""));
      const ips = [];
      if (tr) for (const m of String(row.note || "").matchAll(/\d+\.\d+\.\d+\.\d+/g)) if (!ips.includes(m[0])) ips.push(m[0]);
      if (e.ip && !ips.includes(e.ip)) ips.unshift(e.ip);
      for (const ip of ips) {
        const vl = siteNets.get(e.site.key + "|" + ip.split(".").slice(0, 3).join("."));
        n.ifs.push({ id: tr ? nic + "." + vl : nic, port: nic, tag: tr ? vl : null, vrf: "h", ip, len: lenOf(rec.mask), vlan: tr ? vl : e.vlan });
      }
      const main = n.ifs[0];
      let gw = rec.gw || "";
      if (!gw && main) {
        const g = siteGw.get(e.site.key + "|" + main.vlan);
        if (g && E.inNet(g, main.ip, main.len)) {
          gw = g;
          n.gwAssumed = true;
        }
      }
      if (gw) n.routes.push({ vrf: "h", net: "0.0.0.0", len: 0, via: gw });
      /* the virtual machines the port mapping says live behind this card */
      const rg = /VMs (\d+\.\d+\.\d+)\.(\d+)-(\d+)/.exec(act.map((c) => c.port.note || "").join(" ") || row.note || "");
      if (rg)
        for (const k in DATA.ip) {
          const r = DATA.ip[k];
          if (!r.ip || phys.has(k) || vmTaken.has(k) || r.site !== e.site.key) continue;
          const o = r.ip.split(".");
          if (o.slice(0, 3).join(".") === rg[1] && +o[3] >= +rg[2] && +o[3] <= +rg[3] && !ips.includes(r.ip)) {
            vmTaken.add(k);
            n.alias.push({ name: k, ip: r.ip });
          }
        }
      nodes.set(n.id, n);
      act.forEach((c, i) => addHostCable(c, names[i], false));
      spare.forEach((c) => addHostCable(c, names[0], true));
      function addHostCable(c, eth, backup) {
        const p = portOf(c.dev, c.port.p);
        cables.push({
          id: `${c.dev.name}|${p}~${e.id}|${eth}${backup ? "|B" : ""}`,
          a: [nid(c.dev), p],
          b: [e.id, eth],
          da: c.dev.name,
          db: e.id,
          backup,
          cls: "host",
          media: media(c.port),
          label: c.port.label || "",
          role: c.port.role || "",
          note: c.port.note || "",
        });
      }
    }

    /* ---- bundles: parallel live cables between the same firewall unit and switch, same VLANs */
    const far = (id, port) => {
      for (const c of cables) {
        if (c.backup) continue;
        if (c.a[0] === id && c.a[1] === port) return c.b;
        if (c.b[0] === id && c.b[1] === port) return c.a;
      }
      return null;
    };
    let po = 0;
    for (const n of nodes.values()) {
      if (n.kind !== "fw") continue;
      const by = new Map();
      for (const p of n.ports) {
        const f = far(n.id, p.id);
        if (!f || !p.row || p.row.st !== "Active") continue;
        const k = f[0] + "#" + String(p.row.vlan) + "#" + (/INSIDE/.test(p.row.role || "") ? "in" : /TBC/.test(String(p.row.vlan)) ? p.id : "");
        if (!by.has(k)) by.set(k, []);
        by.get(k).push([p.id, f]);
      }
      for (const l of by.values()) {
        if (l.length < 2) continue;
        po++;
        const s = nodes.get(l[0][1][0]);
        n.lags["agg-" + l.map((x) => x[0].replace(/\D/g, "")).join("-")] = l.map((x) => x[0]);
        s.lags["Po(" + n.id.replace(/^.*-(FW\d+)$/, "$1") + ":" + l.map((x) => x[0].replace(/\D/g, "")).join("+") + ")"] = l.map((x) => x[1][1]);
      }
    }
    const lagOf = (n, p) => Object.keys(n.lags).find((k) => n.lags[k].includes(p)) || p;

    /* ---- routers */
    for (const n of nodes.values()) {
      if (n.kind !== "router") continue;
      const d = n.dev,
        L = LSITE[n.site];
      if (n.cfg)
        for (const i of n.cfg.ifs.values()) {
          if (!i.ip) continue;
          const sub = i.k.includes("."),
            base = i.k.split(".")[0];
          const ph = /^G/.test(i.k);
          const o = ospfRow(d.name, i.k);
          n.ifs.push({ id: i.k, port: ph ? base : null, tag: sub ? i.dot1q || +i.k.split(".")[1] : null, vrf: i.vrf == null ? "0" : String(i.vrf), ip: i.ip, len: i.len, shut: !!i.shut, ospf: o ? { area: 0, cost: o.cost } : null });
        }
      else if (L) {
        n.ifs.push({ id: "G0/0/0", port: "G0/0/0", vrf: "0", ...split(L.mpls) }, { id: "G0/0/1", port: "G0/0/1", vrf: "0", ...split(L.p1) }, { id: "Lo0", vrf: "1", ip: L.lo0, len: 32 });
        n.ports.push({ id: "G0/0/3" });
        for (const g of L.gw) n.ifs.push({ id: "G0/0/3" + g[0], port: "G0/0/3", tag: +g[0].slice(1), vrf: "1", ...split(g[1]) });
        n.ifs.push({ id: "G0/0/3.99", port: "G0/0/3", tag: 99, vrf: "500", ...split(L.mgmt) });
      }
      const src = n.cfg ? n.cfg.routes : L ? [{ net: "0.0.0.0", len: 0, via: E.peer31(split(L.mpls).ip) }, { net: "0.0.0.0", len: 0, via: E.peer31(split(L.p1).ip) }] : [];
      const tr = (LDC[d.name] || []).some((b) => b[3].some((r) => r[0] === "Static" && /track/.test(r[2] || "")));
      for (const r of src) n.routes.push({ vrf: r.vrf || "0", net: r.net, len: r.len, via: r.via, track: tr && r.vrf === "1" && !r.user ? 1 : null });
      if (tr) {
        const t = src.find((r) => r.vrf === "1");
        if (t) n.tracks = [{ id: 1, vrf: "1", target: t.via }];
      }
      /* the /29 behind the management sub-interface is a leaf: nobody else speaks OSPF on it */
      const vr = new Set(n.ifs.filter((i) => i.ospf).map((i) => i.vrf));
      for (const v of vr) n.ospf.push({ vrf: v, redistribute: ["connected", "omp"] });
      const up = n.ifs.filter((i) => i.vrf === "0" && i.port != null).sort((a, b) => (a.id < b.id ? -1 : 1));
      n.omp = { site: n.site, vrfs: ["1", "500"], tlocs: up.slice(0, 2).map((i, k) => ({ color: k ? "private1" : "mpls", iface: i.id, pref: k })) };
    }

    /* ---- switches */
    for (const n of nodes.values()) {
      if (n.kind !== "switch" || !n.cfg) continue;
      const us = n.role === "usw";
      for (const i of n.cfg.ifs.values()) {
        const svi = /^Vlan(\d+)$/.exec(i.k);
        if (svi) {
          if (i.ip) n.ifs.push({ id: i.k, svi: +svi[1], vrf: "0", ip: i.ip, len: i.len, shut: !!i.shut, ospf: us ? { area: 0, cost: 1 } : null });
        } else if (/^Lo/.test(i.k)) n.ifs.push({ id: i.k, vrf: "0", ip: i.ip, len: i.len, ospf: us ? { area: 0, cost: 1 } : null });
        else if (i.phys && i.mode === "routed") {
          let ip = i.ip,
            len = i.len;
          const f = far(n.id, i.k);
          const o = f && nodes.get(f[0]);
          if (!ip && o && o.role === "usw") {
            const pair = [n.site, o.site].sort().join("~");
            const c = DCI[pair];
            if (c) {
              const lo = split(c);
              ip = DCI_LOW[pair] === n.site ? lo.ip : E.peer31(lo.ip);
              len = 31;
            }
          }
          let cost = 1;
          if (o && o.kind === "router") {
            const r = ospfRow(o.id, f[1]);
            if (r) cost = r.cost;
          }
          n.ifs.push({ id: i.k, port: i.k, vrf: "0", ip: ip || null, len: len || null, p2p: !ip, shut: !!i.shut, ospf: us ? { area: 0, cost } : null });
        }
      }
      if (us) n.ospf.push({ vrf: "0" });
      for (const r of n.cfg.routes) n.routes.push({ vrf: "0", net: r.net, len: r.len, via: r.via });
    }

    /* ---- firewalls: one interface per VLAN, in the virtual domain the LLD puts it in */
    const holders = new Set();
    for (const n of nodes.values()) if (n.kind === "router") for (const i of n.ifs) holders.add(i.ip);
    const gws = new Map(); // "site|vlan" -> {ip,len}
    for (const k in DATA.ip) {
      const r = DATA.ip[k];
      if (r.gw && r.vlan != null && !holders.has(r.gw)) gws.set(r.site + "|" + r.vlan, { ip: r.gw, len: lenOf(r.mask) });
    }
    for (const n of nodes.values()) {
      if (n.kind !== "fw") continue;
      const T = FWL3[n.site] || {},
        prim = n.ha && !n.ha.primary ? nodes.get(n.ha.peer) : n;
      const at = new Map(); // vlan -> {port, tag}
      for (const p of n.ports) {
        /* the standby unit's own rows may be marked Backup: its VLANs are still the pair's */
        if (!p.row || p.row.st === "Spare") continue;
        const vs = vlist(p.row.vlan),
          f = far(n.id, p.id);
        const s = f && nodes.get(f[0]);
        const i = s && s.cfg && s.cfg.ifs.get(portKey(s, f[1]));
        for (const v of vs) if (!at.has(v)) at.set(v, { port: lagOf(n, p.id), tag: i && i.mode0 === "access" && i.vlan0 === v ? null : v });
        if (!vs.length && /trunk/i.test(String(p.row.vlan)) && T.SERVICE)
          for (const v in T.SERVICE) if (!at.has(+v)) at.set(+v, { port: lagOf(n, p.id), tag: +v });
      }
      const down = [...at].find(([v]) => v === 100);
      const add = (vdom, v, c, passive, src) => {
        let w = at.get(v);
        if (!w && vdom === "TRANSPORT" && (v === 5 || v === 7) && at.get(v - 1)) {
          /* the edge's second transport sub-interface leaves on the same cable as the first */
          w = { port: at.get(v - 1).port, tag: v };
          if (n === prim) notes.push(`${n.id}: the port mapping lists VLAN ${v - 1} only on ${w.port}; the edge also sends VLAN ${v} on that cable (LLD), so both are taken to be on it.`);
        }
        if (!w && down) {
          w = { port: down[1].port, tag: v };
          if (n === prim) notes.push(`${n.id}: VLAN ${v} is in the LLD but on no firewall port in the port mapping; it is taken to ride the server trunk.`);
        }
        if (!w) return;
        n.ifs.push({ id: "vlan" + v, port: w.port, tag: w.tag, vlan: v, vrf: vdom, ...c, ospf: { area: 0, cost: (FW_COST[n.site] || {})[v] || 1, passive }, src });
      };
      for (const vdom in T) for (const v in T[vdom]) add(vdom, +v, split(T[vdom][v]), [4, 5, 6, 7, 20, 21].includes(+v), "LLD");
      for (const [k, c] of gws) {
        const [site, v] = k.split("|");
        const here = site === n.site || (at.has(+v) && n.ports.some((p) => p.row && far(n.id, p.id) && nodes.get(far(n.id, p.id)[0]).site === site));
        if (here && at.has(+v) && !n.ifs.some((i) => i.vlan === +v)) add("SERVICE", +v, c, true, "IP list");
      }
      for (const v of new Set(n.ifs.map((i) => i.vrf))) n.ospf.push({ vrf: v });
      const mg = n.cfg && [...n.cfg.ifs.values()].find((i) => i.ip);
      if (mg) n.alias = [{ name: "management", ip: mg.ip }];
      n.policy = SIMRULES.get(n.site) || { def: "permit", rules: [] };
      /* what the console changed on the unit */
      if (n.cfg) for (const p of n.ports) { const i = n.cfg.ifs.get(portKey(n, p.id)); if (i && i.shut) p.shut = true; }
    }

    /* ---- an access switch reaches its managers through the edge on VLAN 99 */
    for (const n of nodes.values()) {
      if (n.kind !== "switch" || n.role === "usw") continue;
      const m = n.ifs.find((i) => i.svi === 99);
      if (!m || n.routes.some((r) => r.len === 0)) continue;
      for (const o of nodes.values()) {
        const g = o.kind === "router" && o.ifs.find((i) => i.vrf === "500" && i.tag === 99 && E.inNet(i.ip, m.ip, m.len));
        if (g) {
          n.routes.push({ vrf: "0", net: "0.0.0.0", len: 0, via: g.ip });
          break;
        }
      }
    }
    return { nodes: [...nodes.values()], cables, notes };
  }

  /* the console names a firewall port in lower case and a Cisco port in its short form */
  function portKey(n, p) {
    return n.kind === "fw" ? String(p).toLowerCase().replace(/\s+/g, "") : p;
  }

  return { build, nid, own, cfgOf, cleanPort, portKey };
})();
/* firewall rules somebody added in the simulator, per site (an HA pair shares one table) */
var SIMRULES = new Map();
