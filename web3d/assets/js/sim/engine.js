/* Packet simulator engine: converges a network description, then forwards real PDUs through it.

   There is no drawing of a path anywhere in this file. A network comes in as nodes, ports,
   cables, VLANs, addresses and routing processes; converge() works out link state, spanning
   tree, OSPF, OMP and the routing tables; a PDU is then handed from device to device and every
   device decides for itself, from its own tables, what to do with it. The event list, the PDU
   details, ping and traceroute are all read off that one walk, so they cannot disagree.

   No DOM and no globals: the same file runs in the browser and under `node --test`. */
(function (root, factory) {
  const m = factory();
  if (typeof module === "object" && module.exports) module.exports = m;
  else root.NetEngine = m;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  /* ------------------------------------------------------------------ addresses */
  const ip2n = (s) => String(s).split(".").reduce((a, x) => a * 256 + +x, 0);
  const n2ip = (n) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join(".");
  const ipOk = (s) =>
    /^\d{1,3}(\.\d{1,3}){3}$/.test(String(s || "")) && String(s).split(".").every((x) => +x < 256);
  const netOf = (ip, l) => {
    const n = ip2n(ip);
    return n2ip(n - (n % 2 ** (32 - l)));
  };
  const inNet = (ip, net, l) => netOf(ip, l) === netOf(net, l);
  const maskOf = (l) => n2ip(l ? 2 ** 32 - 2 ** (32 - l) : 0);
  const peer31 = (ip) => {
    const n = ip2n(ip);
    return n2ip(n % 2 ? n - 1 : n + 1);
  };
  const hash = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  /* locally administered on purpose: a made-up address must never look like a real vendor's */
  const macFor = (s) => {
    const a = hash(s),
      b = hash(s + "#");
    const o = [2, (a >>> 24) & 255, (a >>> 16) & 255, (a >>> 8) & 255, a & 255, b & 255];
    const h = o.map((x) => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0, 4) + "." + h.slice(4, 8) + "." + h.slice(8);
  };
  const BCAST = "ffff.ffff.ffff";
  const AD = { C: 0, S: 1, O: 110, E2: 110, m: 251, H: 1 };
  const CODE = {
    C: "connected",
    S: "static",
    O: "OSPF",
    E2: "OSPF external",
    m: "OMP",
    H: "default gateway",
  };

  /* well-known applications for a complex PDU */
  const APPS = {
    PING: { proto: "ICMP" },
    HTTP: { proto: "TCP", port: 80, ask: "GET / HTTP/1.1", ans: "HTTP/1.1 200 OK" },
    HTTPS: { proto: "TCP", port: 443, ask: "TLS ClientHello", ans: "TLS ServerHello" },
    SSH: { proto: "TCP", port: 22, ans: "SSH-2.0 banner" },
    TELNET: { proto: "TCP", port: 23, ans: "login prompt" },
    RDP: { proto: "TCP", port: 3389, ans: "RDP negotiation response" },
    SMB: { proto: "TCP", port: 445, ask: "SMB2 negotiate", ans: "SMB2 negotiate response" },
    FTP: { proto: "TCP", port: 21, ans: "220 service ready" },
    DNS: { proto: "UDP", port: 53, ask: "standard query", ans: "query response" },
    NTP: { proto: "UDP", port: 123, ask: "client request", ans: "server response" },
    SNMP: { proto: "UDP", port: 161, ask: "get-request", ans: "get-response" },
    SYSLOG: { proto: "UDP", port: 514, ask: "log message", oneWay: true },
    TCP: { proto: "TCP" },
    UDP: { proto: "UDP", oneWay: true },
  };

  const asSet = (v) => (v == null || v === "all" ? "all" : v instanceof Set ? v : new Set(v));

  /* ------------------------------------------------------------------ the network */
  class Net {
    constructor(spec) {
      this.nodes = new Map();
      this.cables = new Map();
      this.at = new Map(); // "node|port" -> cables on that port
      this.downNodes = new Set();
      this.cut = new Set();
      this.patched = new Set(); // backup cables somebody plugged in
      this.unplugged = new Set(); // cables pulled because their backup was plugged in
      for (const s of spec.nodes) this.addNode(s);
      for (const c of spec.cables) this.addCable(c);
      this.warm = spec.warm !== false;
      this.notes = [];
    }
    addNode(s) {
      const n = {
        ...s,
        ports: new Map(s.ports.map((p) => [p.id, { ...p, shut: !!p.shut }])),
        ifs: new Map(),
        lags: new Map(Object.entries(s.lags || {})),
        lagOf: new Map(),
        routes: s.routes || [],
        ospf: s.ospf || [],
        omp: s.omp || null,
        sw: s.sw || null,
        ha: s.ha || null,
        policy: s.policy || { rules: [], def: "permit" },
        closed: new Set(s.closed || []),
        alias: s.alias || [],
        rib: new Map(),
        arp: new Map(),
        mac: new Map(),
        sessions: new Map(),
      };
      for (const [k, ps] of n.lags) for (const p of ps) n.lagOf.set(p, k);
      for (const i of s.ifs || [])
        n.ifs.set(i.id, {
          vrf: "0",
          port: null,
          tag: null,
          svi: null,
          shut: false,
          ospf: null,
          ...i,
          mac: i.mac || macFor((s.macKey || s.id) + "|" + (i.port ? i.port : i.id)),
        });
      if (n.sw)
        for (const k in n.sw) {
          const p = n.sw[k];
          p.allowed = asSet(p.allowed);
          if (p.native == null) p.native = 1;
        }
      this.nodes.set(s.id, n);
      return n;
    }
    addCable(c) {
      const o = { ...c };
      this.cables.set(c.id, o);
      for (const [n, p] of [c.a, c.b]) {
        const k = n + "|" + p;
        if (!this.at.has(k)) this.at.set(k, []);
        this.at.get(k).push(o);
      }
    }

    /* ---- physical state */
    nodeUp(id) {
      const n = this.nodes.get(id);
      if (!n) return false;
      /* a stack is one switch: it is up while any member is */
      return n.members ? n.members.some((m) => !this.downNodes.has(m)) : !this.downNodes.has(id);
    }
    /* in an HA pair only one unit forwards; the other takes over when it is gone */
    active(id) {
      const n = this.nodes.get(id);
      if (!this.nodeUp(id)) return false;
      if (!n.ha) return true;
      return n.ha.primary ? true : !this.nodeUp(n.ha.peer);
    }
    plugged(c) {
      if (this.unplugged.has(c.id)) return false;
      return !c.backup || this.patched.has(c.id);
    }
    cableUp(c) {
      if (!this.plugged(c) || this.cut.has(c.id) || c.down) return false;
      for (const [n, p] of [c.a, c.b]) {
        if (!this.nodeUp(n)) return false;
        const port = this.nodes.get(n).ports.get(p);
        if (!port || port.shut || (port.member && this.downNodes.has(port.member))) return false;
      }
      return true;
    }
    cableOn(node, port) {
      return (this.at.get(node + "|" + port) || []).find((c) => this.cableUp(c)) || null;
    }
    portUp(node, port) {
      return !!this.cableOn(node, port);
    }
    /* a logical port is a bundle or a single port */
    logical(n, port) {
      return n.lagOf.get(port) || port;
    }
    members(n, lp) {
      return n.lags.get(lp) || [lp];
    }
    lpUp(n, lp) {
      return this.members(n, lp).some((p) => this.portUp(n.id, p));
    }
    lports(n) {
      const out = new Set();
      for (const p of n.ports.keys()) out.add(this.logical(n, p));
      return [...out];
    }
    swp(n, lp) {
      return n.sw ? n.sw[this.members(n, lp)[0]] || null : null;
    }
    hasVlan(n, v) {
      return !n.vlans || n.vlans.has(v);
    }
    carries(n, lp, v) {
      const p = this.swp(n, lp);
      if (!p || p.mode === "routed" || !this.hasVlan(n, v)) return false;
      if (this.blocked.has(n.id + "|" + lp + "|" + v)) return false;
      return p.mode === "access" ? p.vlan === v : p.allowed === "all" || p.allowed.has(v);
    }
    /* the VLAN a switch puts an arriving frame in, or null when it discards it */
    classify(n, lp, tag) {
      const p = this.swp(n, lp);
      if (!p || p.mode === "routed") return null;
      const v = p.mode === "access" ? (tag == null || tag === p.vlan ? p.vlan : null) : tag == null ? p.native : tag;
      return v != null && this.carries(n, lp, v) ? v : null;
    }
    egressTag(n, lp, v) {
      const p = this.swp(n, lp);
      return p.mode === "access" || v === p.native ? null : v;
    }
    ifUp(n, i) {
      if (!i || i.shut || !this.nodeUp(n.id)) return false;
      if (i.port != null) return this.lpUp(n, i.port);
      if (i.svi != null)
        return this.hasVlan(n, i.svi) && this.lports(n).some((lp) => this.carries(n, lp, i.svi) && this.lpUp(n, lp));
      return true;
    }
    /* what a cable end looks like: the light on it */
    light(c, end) {
      if (!this.plugged(c)) return "off";
      if (!this.cableUp(c)) return "down";
      const [id, port] = end;
      const n = this.nodes.get(id);
      if (n.sw) {
        const lp = this.logical(n, port),
          p = this.swp(n, lp);
        if (p && p.mode === "access" && this.blocked.has(id + "|" + lp + "|" + p.vlan)) return "blocked";
        if (p && p.mode === "trunk")
          for (const k of this.blocked) if (k.startsWith(id + "|" + lp + "|")) return "blocked";
      }
      return "up";
    }

    /* ---- one frame's worth of cable: the far end of a logical port */
    farOf(n, lp, pick) {
      const ups = this.members(n, lp)
        .map((p) => [p, this.cableOn(n.id, p)])
        .filter((x) => x[1]);
      if (!ups.length) return null;
      const [p, c] = ups[(pick || 0) % ups.length];
      const far = c.a[0] === n.id && c.a[1] === p ? c.b : c.a;
      return { port: p, cable: c, node: this.nodes.get(far[0]), toPort: far[1] };
    }
    /* the interface a frame lands on at a router, firewall, host or routed switch port */
    ifFor(n, lp, tag) {
      for (const i of n.ifs.values())
        if (i.port === lp && i.svi == null && (i.tag == null ? null : i.tag) === (tag == null ? null : tag)) return i;
      return null;
    }

    /* ---- everything one interface shares a broadcast domain with */
    domain(n, i) {
      const key = n.id + "|" + i.id;
      if (this.domCache.has(key)) return this.domCache.get(key);
      const att = [],
        seen = new Set(),
        q = [];
      const inside = (sw, v, from) => {
        const k = sw.id + "|" + v;
        if (seen.has(k)) return;
        seen.add(k);
        for (const s of sw.ifs.values()) if (s.svi === v && this.ifUp(sw, s)) att.push({ n: sw, i: s });
        for (const lp of this.lports(sw)) if (lp !== from && this.carries(sw, lp, v)) q.push([sw, lp, this.egressTag(sw, lp, v)]);
      };
      if (this.ifUp(n, i)) {
        if (i.svi != null) inside(n, i.svi, null);
        else {
          att.push({ n, i });
          if (i.port != null) q.push([n, i.port, i.tag]);
        }
      }
      while (q.length) {
        const [x, lp, tag] = q.shift();
        const ends = this.members(x, lp).length > 1 ? this.farAll(x, lp) : [this.farOf(x, lp)];
        for (const f of ends) {
          if (!f) continue;
          const y = f.node,
            ylp = this.logical(y, f.toPort);
          const sp = this.swp(y, ylp);
          if (sp && sp.mode !== "routed") {
            const v = this.classify(y, ylp, tag);
            if (v != null) inside(y, v, ylp);
            continue;
          }
          if (!this.active(y.id)) continue;
          const j = this.ifFor(y, ylp, tag);
          if (j && this.ifUp(y, j) && !att.some((a) => a.i === j)) att.push({ n: y, i: j });
        }
      }
      this.domCache.set(key, att);
      return att;
    }
    farAll(n, lp) {
      const out = [],
        seen = new Set();
      for (let k = 0; k < this.members(n, lp).length; k++) {
        const f = this.farOf(n, lp, k);
        if (f && !seen.has(f.node.id)) {
          seen.add(f.node.id);
          out.push(f);
        }
      }
      return out;
    }
    owner(n, i, ip) {
      return this.domain(n, i).find((a) => a.i.ip === ip || (a.n.alias || []).some((x) => x.ip === ip && this.aliasIf(a.n, x) === a.i)) || null;
    }
    aliasIf(n, x) {
      for (const i of n.ifs.values()) if (i.ip && inNet(x.ip, i.ip, i.len)) return i;
      return null;
    }

    /* ------------------------------------------------------------------ converge */
    converge() {
      this.blocked = new Set();
      this.domCache = new Map();
      this.tunCache = new Map();
      this.spanning();
      this.fillPeers();
      this.tracks();
      this.buildOspf();
      this.buildOmp();
      this.buildExternal();
      this.buildRib();
      for (const n of this.nodes.values()) {
        n.sessions = new Map();
        n.arp = new Map();
        n.mac = new Map();
      }
      if (this.warm) this.warmUp();
      return this;
    }

    /* a tree per VLAN: with a second path between two switches the higher end is blocked */
    spanning() {
      const sws = [...this.nodes.values()].filter((n) => n.sw && this.nodeUp(n.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
      const vl = new Set();
      const edges = [];
      const done = new Set();
      for (const s of sws)
        for (const lp of this.lports(s)) {
          const p = this.swp(s, lp);
          if (!p || p.mode === "routed") continue;
          const f = this.farOf(s, lp);
          if (!f || !f.node.sw) continue;
          const flp = this.logical(f.node, f.toPort),
            fp = this.swp(f.node, flp);
          if (!fp || fp.mode === "routed") continue;
          const id = [s.id + "|" + lp, f.node.id + "|" + flp].sort().join("~");
          if (done.has(id)) continue;
          done.add(id);
          edges.push({ a: s, la: lp, b: f.node, lb: flp });
          for (const x of [p, fp]) {
            if (x.mode === "access") vl.add(x.vlan);
            else if (x.allowed !== "all") x.allowed.forEach((v) => vl.add(v));
          }
          if (s.vlans) s.vlans.forEach((v) => vl.add(v));
        }
      if (edges.length < 2) return;
      for (const v of vl) {
        const par = new Map();
        const find = (x) => {
          while (par.has(x) && par.get(x) !== x) x = par.get(x);
          return x;
        };
        for (const e of edges) {
          if (!this.carries(e.a, e.la, v) || !this.carries(e.b, e.lb, v)) continue;
          const ra = find(e.a.id),
            rb = find(e.b.id);
          if (ra !== rb) par.set(rb, ra);
          else this.blocked.add((e.a.id > e.b.id ? e.a.id + "|" + e.la : e.b.id + "|" + e.lb) + "|" + v);
        }
      }
    }

    /* the unnumbered end of a point-to-point segment: a /31 has exactly two addresses, so when
       the design names one of them the other is arithmetic */
    fillPeers() {
      for (const n of this.nodes.values())
        for (const i of n.ifs.values()) {
          if (i.src === "/31") {
            i.ip = null;
            i.len = null;
          }
        }
      let hit = false;
      for (const n of this.nodes.values())
        for (const i of n.ifs.values()) {
          if (i.ip || !i.p2p || !this.ifUp(n, i)) continue;
          const others = this.domain(n, i).filter((a) => a.i !== i);
          if (others.length !== 1 || others[0].i.len !== 31 || !others[0].i.ip) continue;
          i.ip = peer31(others[0].i.ip);
          i.len = 31;
          i.src = "/31";
          i.from = others[0].n.id + " " + others[0].i.id;
          hit = true;
        }
      if (hit) this.domCache.clear();
    }

    tracks() {
      for (const n of this.nodes.values()) {
        n.trackUp = new Map();
        for (const t of n.tracks || []) {
          let up = false;
          for (const i of n.ifs.values())
            if (i.vrf === t.vrf && i.ip && this.ifUp(n, i) && inNet(t.target, i.ip, i.len) && this.owner(n, i, t.target)) up = true;
          n.trackUp.set(t.id, up);
        }
      }
    }

    /* ---- OSPF: one shortest-path tree per process, over adjacencies that really exist */
    buildOspf() {
      this.procs = new Map(); // "node|vrf" -> {n, vrf, ifs, adj, dist, first}
      for (const n of this.nodes.values()) {
        if (!this.active(n.id)) continue;
        for (const o of n.ospf) {
          const ifs = [...n.ifs.values()].filter((i) => i.vrf === o.vrf && i.ospf && i.ip && this.ifUp(n, i));
          this.procs.set(n.id + "|" + o.vrf, { key: n.id + "|" + o.vrf, n, vrf: o.vrf, o, ifs, adj: [] });
        }
      }
      for (const p of this.procs.values())
        for (const i of p.ifs) {
          if (i.ospf.passive) continue;
          for (const a of this.domain(p.n, i)) {
            if (a.i === i || a.n === p.n || !a.i.ospf || a.i.ospf.passive || !a.i.ip) continue;
            if (a.i.len !== i.len || !inNet(a.i.ip, i.ip, i.len)) continue;
            if ((a.i.ospf.area || 0) !== (i.ospf.area || 0)) continue;
            const q = this.procs.get(a.n.id + "|" + a.i.vrf);
            if (q) p.adj.push({ to: q, via: a.i.ip, out: i, cost: i.ospf.cost || 1 });
          }
        }
      for (const p of this.procs.values()) this.spf(p);
    }
    spf(root) {
      const dist = new Map([[root.key, 0]]),
        first = new Map([[root.key, []]]),
        done = new Set();
      for (;;) {
        let u = null;
        for (const [k, d] of dist) if (!done.has(k) && (u === null || d < dist.get(u))) u = k;
        if (u === null) break;
        done.add(u);
        const pu = this.procs.get(u);
        for (const e of pu.adj) {
          const k = e.to.key,
            d = dist.get(u) + e.cost;
          const fh = u === root.key ? [{ via: e.via, iface: e.out.id, peer: e.to.n.id }] : first.get(u);
          if (!dist.has(k) || d < dist.get(k)) {
            dist.set(k, d);
            first.set(k, fh.slice());
          } else if (d === dist.get(k))
            for (const h of fh) if (!first.get(k).some((x) => x.via === h.via && x.iface === h.iface)) first.get(k).push(h);
        }
      }
      root.dist = dist;
      root.first = first;
      root.intra = new Map(); // "net/len" -> {net,len,cost,hops}
      for (const [k, d] of dist) {
        if (k === root.key) continue;
        const q = this.procs.get(k);
        for (const i of q.ifs) {
          const net = netOf(i.ip, i.len),
            id = net + "/" + i.len,
            c = d + (i.ospf.cost || 1);
          const cur = root.intra.get(id);
          if (!cur || c < cur.cost) root.intra.set(id, { net, len: i.len, cost: c, hops: first.get(k).slice(), origin: q.n.id });
          else if (c === cur.cost)
            for (const h of first.get(k)) if (!cur.hops.some((x) => x.via === h.via && x.iface === h.iface)) cur.hops.push(h);
        }
      }
    }

    connectedOf(n, vrf) {
      const out = [];
      for (const i of n.ifs.values())
        if (i.vrf === vrf && i.ip && i.len != null && this.ifUp(n, i)) out.push({ net: netOf(i.ip, i.len), len: i.len, iface: i.id });
      return out;
    }
    staticsOf(n, vrf) {
      return n.routes.filter((r) => {
        if ((r.vrf || "0") !== vrf) return false;
        if (r.track != null && !n.trackUp.get(r.track)) return false;
        for (const i of n.ifs.values()) if (i.vrf === vrf && i.ip && i.ip !== r.via && inNet(r.via, i.ip, i.len) && this.ifUp(n, i)) return true;
        return false;
      });
    }

    /* ---- OMP: what each edge advertises, and the path selection the controllers apply */
    buildOmp() {
      this.edges = [...this.nodes.values()].filter((n) => n.omp && this.active(n.id));
      this.ompAdv = [];
      for (const c of this.edges)
        for (const vrf of c.omp.vrfs) {
          const got = new Map();
          const add = (net, len, origin, metric) => {
            const id = net + "/" + len;
            if (!got.has(id)) got.set(id, { net, len, origin, metric, from: c, vrf });
          };
          for (const r of this.connectedOf(c, vrf)) add(r.net, r.len, 0, 0);
          for (const r of this.staticsOf(c, vrf)) add(r.net, r.len, 1, 0);
          const p = this.procs.get(c.id + "|" + vrf);
          if (p) for (const r of p.intra.values()) add(r.net, r.len, 2, r.cost);
          this.ompAdv.push(...got.values());
        }
      this.ompRib = new Map(); // "node|vrf" -> Map(prefix -> [adv])
      for (const d of this.edges)
        for (const vrf of d.omp.vrfs) {
          const by = new Map();
          for (const a of this.ompAdv) {
            if (a.vrf !== vrf || a.from === d || a.from.omp.site === d.omp.site) continue;
            if (!this.tunnel(d, a.from)) continue;
            const id = a.net + "/" + a.len;
            if (!by.has(id)) by.set(id, []);
            by.get(id).push(a);
          }
          for (const [id, l] of by) {
            l.sort((x, y) => x.origin - y.origin || x.metric - y.metric);
            by.set(id, {
              best: l.filter((x) => x.origin === l[0].origin && x.metric === l[0].metric),
              all: l,
            });
          }
          this.ompRib.set(d.id + "|" + vrf, by);
        }
    }
    /* the tunnel two edges would use now: mpls first, private1 next, each only while the
       underlay carries it both ways (that is what BFD measures) */
    tunnel(a, b) {
      const k = a.id + ">" + b.id;
      if (this.tunCache.has(k)) return this.tunCache.get(k);
      let best = null;
      const pairs = [];
      for (const x of a.omp.tlocs) for (const y of b.omp.tlocs) pairs.push([x, y]);
      pairs.sort((p, q) => (p[0].color === p[1].color ? 0 : 10) + p[0].pref + p[1].pref - ((q[0].color === q[1].color ? 0 : 10) + q[0].pref + q[1].pref));
      for (const [x, y] of pairs)
        if (this.bfd(a, x, b, y)) {
          best = { from: a, to: b, src: x, dst: y };
          break;
        }
      this.tunCache.set(k, best);
      return best;
    }
    bfd(a, x, b, y) {
      return this.walk(a, x, b, y) && this.walk(b, y, a, x);
    }
    /* why no tunnel between two edges is up: for each colour both have, where its way ends */
    tunnelLost(a, b) {
      const out = [];
      for (const x of a.omp.tlocs)
        for (const y of b.omp.tlocs) {
          if (x.color !== y.color) continue;
          this.lost = null;
          if (!this.bfd(a, x, b, y)) out.push({ color: x.color, ...this.lost });
        }
      return out;
    }
    walk(a, x, b, y) {
      const lose = (n, code, info) => ((this.lost = { n, code, ...info }), false);
      const ia = a.ifs.get(x.iface),
        ib = b.ifs.get(y.iface);
      if (!ia || !ia.ip || !this.ifUp(a, ia)) return lose(a, "ifdown", { i: ia });
      if (!ib || !ib.ip || !this.ifUp(b, ib)) return lose(b, "ifdown", { i: ib });
      let n = a,
        vrf = "0",
        out = ia,
        nh = null;
      if (inNet(ib.ip, ia.ip, ia.len)) nh = ib.ip;
      else {
        const r = this.staticsOf(a, "0").find((r) => inNet(ib.ip, r.net, r.len) && inNet(r.via, ia.ip, ia.len));
        if (!r) return lose(a, "static", { dst: ib.ip, i: ia });
        nh = r.via;
      }
      for (let k = 0; k < 24; k++) {
        const o = this.owner(n, out, nh);
        if (!o) return lose(n, "nh", { nh, i: out });
        if (o.i.ip === ib.ip) return o.n === b;
        n = o.n;
        vrf = o.i.vrf;
        const r = this.underlay(n, vrf, ib.ip);
        if (!r) return lose(n, "noroute", { dst: ib.ip, vrf });
        out = n.ifs.get(r.iface);
        nh = r.via || ib.ip;
      }
      return lose(n, "loop", { dst: ib.ip });
    }
    underlay(n, vrf, ip) {
      let best = null;
      const take = (net, len, ad, iface, via) => {
        if (!inNet(ip, net, len)) return;
        if (!best || len > best.len || (len === best.len && ad < best.ad)) best = { len, ad, iface, via };
      };
      for (const r of this.connectedOf(n, vrf)) take(r.net, r.len, 0, r.iface, null);
      for (const r of this.staticsOf(n, vrf)) {
        const i = [...n.ifs.values()].find((i) => i.vrf === vrf && i.ip && inNet(r.via, i.ip, i.len) && this.ifUp(n, i));
        if (i) take(r.net, r.len, 1, i.id, r.via);
      }
      const p = this.procs.get(n.id + "|" + vrf);
      if (p) for (const r of p.intra.values()) take(r.net, r.len, 110, r.hops[0].iface, r.hops[0].via);
      return best;
    }

    /* ---- external OSPF routes: what an edge redistributes, with the down bit respected so a
       second edge at the same site never takes the overlay back in from OSPF */
    buildExternal() {
      for (const p of this.procs.values()) p.ext = new Map();
      for (const q of this.procs.values()) {
        const rd = new Set(q.o.redistribute || []);
        if (!rd.size) continue;
        const list = [];
        if (rd.has("connected"))
          for (const r of this.connectedOf(q.n, q.vrf)) if (!q.ifs.some((i) => i.id === r.iface)) list.push({ ...r, dn: false, how: "connected" });
        if (rd.has("static")) for (const r of this.staticsOf(q.n, q.vrf)) list.push({ net: r.net, len: r.len, dn: false, how: "static" });
        if (rd.has("omp") && q.n.omp) {
          const own = new Set([...this.connectedOf(q.n, q.vrf), ...this.staticsOf(q.n, q.vrf), ...q.intra.values()].map((r) => r.net + "/" + r.len));
          const m = this.ompRib.get(q.n.id + "|" + q.vrf);
          if (m) for (const [id, e] of m) if (!own.has(id)) list.push({ net: e.best[0].net, len: e.best[0].len, dn: true, how: "OMP" });
        }
        for (const p of this.procs.values()) {
          if (p === q || !p.dist.has(q.key)) continue;
          for (const r of list) {
            if (r.dn && p.n.omp) continue;
            const id = r.net + "/" + r.len,
              d = p.dist.get(q.key),
              cur = p.ext.get(id);
            if (!cur || d < cur.fwd) p.ext.set(id, { net: r.net, len: r.len, metric: 20, fwd: d, hops: p.first.get(q.key).slice(), origin: q.n.id, how: r.how });
            else if (d === cur.fwd)
              for (const h of p.first.get(q.key)) if (!cur.hops.some((x) => x.via === h.via && x.iface === h.iface)) cur.hops.push(h);
          }
        }
      }
    }

    /* ---- the routing table: lowest distance per prefix */
    buildRib() {
      for (const n of this.nodes.values()) {
        n.rib = new Map();
        const vrfs = new Set([...n.ifs.values()].map((i) => i.vrf));
        for (const vrf of vrfs) {
          const t = new Map();
          const put = (r) => {
            const id = r.net + "/" + r.len,
              cur = t.get(id);
            if (!cur || r.ad < cur.ad) t.set(id, r);
            else if (r.ad === cur.ad && r.code === cur.code && r.hops && cur.hops)
              for (const h of r.hops) if (!cur.hops.some((x) => x.via === h.via && x.iface === h.iface)) cur.hops.push(h);
          };
          for (const r of this.connectedOf(n, vrf)) put({ net: r.net, len: r.len, code: "C", ad: AD.C, hops: [{ via: null, iface: r.iface }] });
          for (const r of this.staticsOf(n, vrf)) {
            const i = [...n.ifs.values()].find((i) => i.vrf === vrf && i.ip && inNet(r.via, i.ip, i.len) && this.ifUp(n, i));
            put({ net: r.net, len: r.len, code: n.kind === "host" ? "H" : "S", ad: r.ad || AD.S, track: r.track, src: r.src, hops: [{ via: r.via, iface: i.id }] });
          }
          const p = this.procs.get(n.id + "|" + vrf);
          if (p) {
            for (const r of p.intra.values()) put({ net: r.net, len: r.len, code: "O", ad: AD.O, metric: r.cost, hops: r.hops.slice(), origin: r.origin });
            for (const [id, r] of p.ext)
              if (!p.intra.has(id)) put({ net: r.net, len: r.len, code: "E2", ad: AD.E2, metric: r.metric, hops: r.hops.slice(), origin: r.origin, how: r.how });
          }
          const m = this.ompRib.get(n.id + "|" + vrf);
          if (m) for (const e of m.values()) put({ net: e.best[0].net, len: e.best[0].len, code: "m", ad: AD.m, peers: e.best.map((a) => a.from.id), origin: e.best[0].from.id });
          n.rib.set(vrf, [...t.values()].sort((a, b) => b.len - a.len || ip2n(a.net) - ip2n(b.net)));
        }
      }
    }
    lookup(n, vrf, ip) {
      for (const r of n.rib.get(vrf) || []) if (inNet(ip, r.net, r.len)) return r;
      return null;
    }

    /* ---- the tables of a network that has been carrying traffic: every neighbour resolved */
    warmUp() {
      for (const n of this.nodes.values()) {
        if (!this.active(n.id)) continue;
        for (const i of n.ifs.values()) {
          if (!i.ip || !this.ifUp(n, i)) continue;
          for (const a of this.domain(n, i)) {
            if (a.i === i || !a.i.ip) continue;
            n.arp.set(i.id + "|" + a.i.ip, a.i.mac);
            for (const x of a.n.alias || []) if (this.aliasIf(a.n, x) === a.i) n.arp.set(i.id + "|" + x.ip, a.i.mac);
          }
          this.teach(n, i);
        }
      }
    }
    /* what every switch learns when this interface sends one broadcast */
    teach(n, i) {
      const seen = new Set(),
        q = [];
      const inside = (sw, v, from) => {
        const k = sw.id + "|" + v;
        if (seen.has(k)) return;
        seen.add(k);
        if (from != null) sw.mac.set(v + "|" + i.mac, from);
        for (const lp of this.lports(sw)) if (lp !== from && this.carries(sw, lp, v)) q.push([sw, lp, this.egressTag(sw, lp, v)]);
      };
      if (i.svi != null) inside(n, i.svi, null);
      else if (i.port != null) q.push([n, i.port, i.tag]);
      while (q.length) {
        const [x, lp, tag] = q.shift();
        const f = this.farOf(x, lp);
        if (!f || !f.node.sw) continue;
        const ylp = this.logical(f.node, f.toPort),
          v = this.classify(f.node, ylp, tag);
        if (v != null) inside(f.node, v, ylp);
      }
    }
  }

  /* ------------------------------------------------------------------ PDUs in flight */
  const TICK = 1; // ms per device, the way a step-by-step simulator counts
  let FLOW = 0;

  class Run {
    constructor(net, opt) {
      this.net = net;
      this.opt = { record: true, glean: true, limit: 20000, ...(opt || {}) };
      this.reset();
    }
    reset() {
      this.t = 0;
      this.q = [];
      this.seq = 0;
      this.evs = 0;
      this.ev = null;
      this.events = [];
      this.flows = new Map();
      this.wait = new Map(); // packets held for ARP
    }

    /* ---- start a PDU */
    send(p) {
      const app = APPS[p.app || "PING"] || APPS.PING;
      const f = {
        id: ++FLOW,
        src: p.src,
        srcIp: p.srcIp || null, // which of its own addresses the source uses; else the one it leaves from
        vrf: p.vrf,
        dst: p.dst,
        app: p.app || "PING",
        proto: app.proto,
        ttl: p.ttl || 255,
        tos: p.tos || 0,
        size: p.size || 100,
        sport: p.sport || 49152 + (hash(p.src + p.dst + FLOW) % 16000),
        dport: p.dport || app.port || 0,
        icmpSeq: p.seq || 1,
        color: p.color || "#2f6fb2",
        ref: p.ref || null,
        status: "progress",
        why: "",
        code: "", // the kind of failure, in one word: see drop()
        sent: this.t,
        done: null,
        pending: 0,
        replies: [],
      };
      if (p.probe) f.probe = true;
      this.flows.set(f.id, f);
      this.enqueue({ t: this.t, node: f.src, origin: true, flow: f });
      return f;
    }
    enqueue(x) {
      // the event that put this PDU on its way: following it back from the end gives the path
      if (x.par === undefined) x.par = x.origin || !this.ev ? null : this.ev.n;
      x.s = ++this.seq;
      x.flow.pending++;
      this.q.push(x);
    }
    idle() {
      return !this.q.length;
    }
    /* one tick: every PDU that is due at the next moment */
    forward() {
      if (!this.q.length) return [];
      const t = Math.min(...this.q.map((x) => x.t));
      const due = this.q.filter((x) => x.t === t).sort((a, b) => a.s - b.s);
      this.q = this.q.filter((x) => x.t !== t);
      this.t = t;
      const from = this.events.length;
      for (const x of due) this.handle(x);
      return this.events.slice(from);
    }
    drain() {
      let guard = 0;
      while (this.q.length && guard++ < 4000 && this.seq < this.opt.limit) this.forward();
      return this;
    }

    /* ---- one device, one PDU */
    handle(x) {
      const f = x.flow;
      const n = this.net.nodes.get(x.node);
      const ev = {
        n: ++this.evs,
        par: x.par,
        t: x.t,
        flow: f.id,
        color: f.color,
        last: x.from || null,
        at: x.node,
        inPort: x.port || null,
        cable: x.cable || null,
        type: x.frame ? typeOf(x.frame) : f.proto,
        fin: x.frame || null,
        fout: null,
        outs: [],
        in: [],
        out: [],
        st: "forward",
        why: "",
      };
      this.ev = ev;
      if (x.cable) {
        const c = this.net.cables.get(x.cable);
        if (!c || !this.net.cableUp(c)) {
          this.push(ev);
          ev.at = x.from;
          this.drop(1, "The cable went down while the frame was on it.", "link");
          return this.after(f);
        }
      }
      this.push(ev);
      if (!n || !this.net.nodeUp(n.id)) {
        this.drop(1, x.node + " is powered off.", "power");
        return this.after(f);
      }
      if (x.origin) this.originate(n, f);
      else if (x.release) this.release(n, x);
      else this.receive(n, x, f);
      this.after(f);
    }
    push(ev) {
      this.events.push(ev);
      if (this.events.length > this.opt.limit) this.events.splice(0, 1000);
    }
    after(f) {
      f.pending--;
      if (f.pending > 0 || f.status !== "progress") return;
      const held = [...this.wait].find(([, l]) => l.some((w) => w.flow === f));
      const silent = (node, iface, nh, ev) => {
        f.why = `${node.split("/").pop()} asked who has ${nh} and nothing in its VLAN answered, so the packet was never sent.`;
        Object.assign(f, { code: "arp", dropAt: node, dropEv: ev, info: { nh, iface } });
      };
      if (held) {
        const [node, iface, nh] = held[0].split("|");
        f.status = "fail";
        if (!f.why) silent(node, iface, nh, held[1].find((w) => w.flow === f).ev);
      } else if (f.code === "arpfirst" && !this.net.nodes.get(f.dropAt).arp.has(f.info.iface + "|" + f.info.nh)) {
        /* the ARP request that went out in its place was not answered either */
        f.status = "fail";
        silent(f.dropAt, f.info.iface, f.info.nh, f.dropEv);
      } else if (f.oneWayOk) f.status = "ok";
      else {
        f.status = "fail";
        f.why = f.why || "No answer came back.";
        f.code = f.code || "noanswer";
      }
      f.done = this.t;
    }
    L(side, layer, text) {
      if (this.opt.record) this.ev[side].push([layer, text]);
    }
    /* code: link, nocable, ifdown, power (layer 1); vlan, stp, tag, mac, standby, arpfirst, arp
       (layer 2); noroute, nogw, noip, tunnel, ttl, nothost (layer 3); policy, refused (layer 4).
       info: what the code is about, for whoever explains it */
    drop(layer, why, code, info) {
      const ev = this.ev,
        f = this.flows.get(ev.flow);
      ev.st = "drop";
      ev.why = why;
      ev.code = code || "";
      this.L("in", layer, why);
      if (!f.quiet && !ev.flood) {
        f.why = f.why || ev.at + ": " + why;
        if (!f.dropAt) Object.assign(f, { dropAt: ev.at, dropEv: ev.n, code: code || "", info: info || null });
      }
    }

    /* ---- the source device builds the first packet */
    originate(n, f) {
      const ev = this.ev;
      ev.st = "origin";
      const vrf = n.kind === "host" ? "h" : f.vrf || defaultVrf(n);
      f.vrf = vrf;
      if (n.kind === "host" && ![...n.ifs.values()].some((i) => i.ip)) return this.drop(3, n.id + " has no IP address.", "noip");
      const mine = this.local(n, vrf, f.dst);
      if (mine) {
        this.L("in", 3, `${f.dst} is ${n.id}'s own address: the PDU never leaves the device.`);
        f.status = "ok";
        f.done = this.t;
        ev.st = "accept";
        return;
      }
      const l4 =
        f.proto === "ICMP"
          ? { type: "echo", id: f.id, seq: f.icmpSeq }
          : f.proto === "TCP"
            ? { sport: f.sport, dport: f.dport, flags: "SYN", seq: 0, ack: 0 }
            : { sport: f.sport, dport: f.dport, info: (APPS[f.app] || {}).ask || "datagram" };
      const ip = { src: f.srcIp, dst: f.dst, ttl: f.ttl, proto: f.proto, tos: f.tos, id: f.id, size: f.size, l4 };
      if (f.proto === "ICMP") this.L("out", 3, `The ping process creates an ICMP echo request, sequence ${f.icmpSeq}.`);
      else {
        if (f.app !== f.proto) this.L("out", 7, `${f.app} client opens a request to ${f.dst}.`);
        this.L("out", 4, f.proto === "TCP" ? `TCP sends a SYN from port ${f.sport} to port ${f.dport} to open the connection.` : `UDP datagram from port ${f.sport} to port ${f.dport}.`);
      }
      this.route(n, vrf, ip, f, { own: true });
    }

    /* ---- a frame arrives on a port */
    receive(n, x, f) {
      const net = this.net,
        fr = x.frame,
        ev = this.ev;
      const lp = net.logical(n, x.port);
      this.L("in", 1, `Port ${x.port} receives the frame from ${x.from}.`);
      const sp = net.swp(n, lp);
      if (sp && sp.mode !== "routed") return this.bridgeIn(n, lp, fr, f);
      if (n.ha && !net.active(n.id)) {
        ev.flood = true;
        return this.drop(2, "This unit is the standby member of the HA pair: it does not forward.", "standby");
      }
      const i = net.ifFor(n, lp, fr.tag);
      if (!i) {
        ev.flood = fr.dst === BCAST;
        return this.drop(2, fr.tag == null ? `Untagged frame, and ${x.port} has no untagged interface.` : `The frame is tagged VLAN ${fr.tag} and no interface on ${x.port} uses that VLAN.`, "tag", { port: x.port, tag: fr.tag });
      }
      if (!net.ifUp(n, i)) return this.drop(2, `${i.id} is down.`, "ifdown", { iface: i.id });
      if (fr.tag != null) this.L("in", 2, `802.1Q tag ${fr.tag} selects interface ${i.id}.`);
      if (fr.dst !== BCAST && fr.dst !== i.mac) {
        ev.flood = true;
        return this.drop(2, `The destination MAC ${fr.dst} is not this interface's address: the frame is ignored.`, "mac");
      }
      this.up(n, i, fr, f);
    }

    /* ---- layer 2: classify, learn, switch */
    bridgeIn(n, lp, fr, f) {
      const net = this.net,
        sp = net.swp(n, lp),
        v = net.classify(n, lp, fr.tag);
      if (v == null) {
        this.ev.flood = fr.dst === BCAST;
        const why =
          sp.mode === "access"
            ? net.hasVlan(n, sp.vlan)
              ? `${lp} is an access port in VLAN ${sp.vlan}: a frame tagged ${fr.tag} is discarded.`
              : `VLAN ${sp.vlan} does not exist on this switch, so ${lp} is inactive.`
            : fr.tag != null && !net.hasVlan(n, fr.tag)
              ? `VLAN ${fr.tag} does not exist on this switch: the frame is discarded.`
              : net.blocked.has(n.id + "|" + lp + "|" + (fr.tag == null ? sp.native : fr.tag))
                ? `${lp} is blocked by spanning tree in this VLAN.`
                : `VLAN ${fr.tag == null ? sp.native + " (native)" : fr.tag} is not allowed on trunk ${lp}.`;
        return this.drop(2, why, / spanning tree /.test(why) ? "stp" : "vlan", { port: lp, vlan: sp.mode === "access" ? sp.vlan : fr.tag == null ? sp.native : fr.tag });
      }
      this.L("in", 2, `${lp} is ${sp.mode === "access" ? "an access port" : "a trunk"}: the frame belongs to VLAN ${v}.`);
      const key = v + "|" + fr.src;
      if (n.mac.get(key) !== lp) {
        this.L("in", 2, `MAC table: learn ${fr.src} on ${lp}.`);
        n.mac.set(key, lp);
      }
      this.bridge(n, v, { ...fr, tag: null }, f, lp);
    }
    bridge(n, v, fr, f, from) {
      const net = this.net,
        svi = [...n.ifs.values()].find((i) => i.svi === v && net.ifUp(n, i));
      if (from != null && svi && (fr.dst === svi.mac || fr.dst === BCAST)) {
        const only = fr.dst === svi.mac;
        if (only) this.L("in", 2, `The destination MAC is this switch's ${svi.id}: the frame goes up to layer 3.`);
        if (only) return this.up(n, svi, fr, f);
        if (fr.et === "ARP" && this.mineOn(n, svi, fr.arp.tip)) this.up(n, svi, fr, f);
      }
      if (fr.dst !== BCAST) {
        const lp = n.mac.get(v + "|" + fr.dst);
        if (lp != null && lp === from) {
          this.ev.flood = true;
          return this.drop(2, "The destination is on the port the frame came from: filtered.", "mac");
        }
        if (lp != null && net.carries(n, lp, v) && net.lpUp(n, lp)) {
          this.L("out", 2, `MAC table: ${fr.dst} is on ${lp}, VLAN ${v}. The frame is switched out of that port.`);
          return this.emit(n, lp, { ...fr, tag: net.egressTag(n, lp, v) }, f);
        }
        this.L("out", 2, `${fr.dst} is not in the MAC table for VLAN ${v}: unknown unicast, flood the VLAN.`);
      } else this.L("out", 2, `Broadcast: flood every other port in VLAN ${v}.`);
      let sent = 0;
      for (const lp of net.lports(n)) {
        if (lp === from || !net.carries(n, lp, v) || !net.lpUp(n, lp)) continue;
        const far = net.farOf(n, lp);
        if (far && far.node.kind === "host" && far.node.ifs.size && !net.ifFor(far.node, net.logical(far.node, far.toPort), net.egressTag(n, lp, v))) continue;
        if (far && far.node.ha && !net.active(far.node.id)) continue;
        /* a teamed server listens on one card: the copy on the standby card is not a second host */
        if (far && far.node.kind === "host" && net.farOf(far.node, net.logical(far.node, far.toPort)).port !== far.toPort) continue;
        this.emit(n, lp, { ...fr, tag: net.egressTag(n, lp, v) }, f);
        sent++;
      }
      if (!sent && this.ev.st !== "accept") this.drop(2, `No other live port carries VLAN ${v}: the frame goes nowhere.`, "vlan", { vlan: v });
    }
    /* put a frame on a cable */
    emit(n, lp, fr, f) {
      const pick = n.kind === "host" ? 0 : hash(fr.ip ? fr.ip.src + fr.ip.dst : fr.src);
      const far = this.net.farOf(n, lp, pick);
      if (!far) return this.drop(1, `${lp} has no live cable.`, "nocable", { port: lp });
      this.ev.fout = this.ev.fout || fr;
      this.L("out", 1, `Port ${far.port} sends the frame to ${far.node.id}.`);
      this.ev.outs.push({ port: far.port, cable: far.cable.id, to: far.node.id, toPort: far.toPort, frame: fr });
      this.enqueue({ t: this.t + TICK, node: far.node.id, port: far.toPort, from: n.id, cable: far.cable.id, frame: fr, flow: f });
    }

    /* ---- an L3 interface takes the frame */
    mineOn(n, i, ip) {
      return i.ip === ip || (n.alias || []).some((x) => x.ip === ip && this.net.aliasIf(n, x) === i);
    }
    local(n, vrf, ip) {
      for (const i of n.ifs.values()) if (i.vrf === vrf && this.mineOn(n, i, ip) && this.net.ifUp(n, i)) return i;
      return null;
    }
    up(n, i, fr, f) {
      const ev = this.ev;
      if (fr.et === "ARP") {
        const a = fr.arp;
        if (!this.mineOn(n, i, a.tip)) {
          ev.flood = true;
          return this.drop(2, `ARP asks for ${a.tip}, which is not this interface: ignored.`, "mac");
        }
        n.arp.set(i.id + "|" + a.sip, a.smac);
        this.L("in", 2, `ARP table: ${a.sip} is at ${a.smac}.`);
        if (a.op === "request") {
          this.L("out", 2, `ARP reply: ${a.tip} is at ${i.mac}.`);
          this.link(n, i, { src: i.mac, dst: a.smac, et: "ARP", arp: { op: "reply", smac: i.mac, sip: a.tip, tmac: a.smac, tip: a.sip } }, f);
          return;
        }
        ev.st = "accept";
        const k = n.id + "|" + i.id + "|" + a.sip,
          held = this.wait.get(k) || [];
        this.wait.delete(k);
        for (const w of held) this.enqueue({ t: this.t, node: n.id, release: true, iface: i.id, nh: a.sip, ip: w.ip, flow: w.flow, from: n.id, par: w.ev });
        return;
      }
      const ip = fr.ip;
      this.L("in", 2, `The destination MAC is ${n.id}'s ${i.id}: the packet inside is processed.`);
      this.L("in", 3, `IP ${ip.src} → ${ip.dst}, TTL ${ip.ttl}${n.kind === "host" ? "" : `, table ${vrfName(n, i.vrf)}`}.`);
      if (this.local(n, i.vrf, ip.dst)) {
        if (ip.esp) return this.decap(n, i, ip, f);
        return this.deliver(n, i, ip, f);
      }
      if (n.kind === "host") return this.drop(3, `${ip.dst} is not an address of this host, and a host does not route.`, "nothost");
      if (ip.ttl <= 1) {
        this.drop(3, "TTL would reach 0: the packet is discarded" + (n.kind === "fw" ? "." : " and ICMP time exceeded goes back."), "ttl");
        return this.icmpError(n, i.vrf, i, ip, "time-exceeded", f);
      }
      this.route(n, i.vrf, { ...ip, ttl: ip.ttl - 1 }, f, { in: i });
    }
    release(n, x) {
      const i = n.ifs.get(x.iface);
      this.ev.type = typeOf({ et: "IPv4", ip: x.ip });
      this.L("in", 2, `ARP for ${x.nh} resolved: the held packet is sent now.`);
      this.resolve(n, i, x.nh, x.ip, x.flow);
    }

    /* ---- layer 3: longest prefix, next hop, policy */
    route(n, vrf, ip, f, how) {
      const net = this.net,
        r = net.lookup(n, vrf, ip.dst);
      if (!r) {
        /* a default route matches anything, so only a real prefix is worth pointing at */
        const other = [...n.rib.keys()].find((k) => k !== vrf && (net.lookup(n, k, ip.dst) || {}).len);
        this.drop(
          3,
          n.kind === "host"
            ? `${ip.dst} is not on this subnet and the host has no working default gateway.`
            : `No route to ${ip.dst} in ${vrfName(n, vrf)}.` + (other ? ` ${vrfName(n, other)} does have one.` : ""),
          n.kind === "host" ? "nogw" : "noroute",
          { vrf, dst: ip.dst, other: other || null }
        );
        if (!how.own && n.kind !== "fw") this.icmpError(n, vrf, how.in, ip, "unreachable", f);
        return;
      }
      this.L("out", 3, `Longest match for ${ip.dst} in ${vrfName(n, vrf)}: ${r.net}/${r.len}, ${CODE[r.code]}${r.metric != null ? `, metric ${r.metric}` : ""}.`);
      this.ev.route = { code: r.code, net: r.net, len: r.len, vrf, metric: r.metric, src: r.src, origin: r.origin };
      if (r.code === "m") return this.encap(n, vrf, r, ip, f, how);
      const h = r.hops[hash(ip.src + ip.dst + ip.proto + (ip.l4.sport || 0) + (ip.l4.dport || 0)) % r.hops.length];
      if (r.hops.length > 1) this.L("out", 3, `${r.hops.length} equal-cost next hops: the flow hash picks ${h.via || h.iface}.`);
      const out = n.ifs.get(h.iface),
        nh = h.via || ip.dst;
      this.ev.nh = nh;
      this.ev.outIf = out.id;
      if (!ip.src) ip = { ...ip, src: srcFor(n, out) };
      if (n.kind === "fw" && !how.own) {
        const v = this.policy(n, how.in, out, ip);
        this.ev.policy = v;
        if (!v.ok) return this.drop(4, v.why, "policy", { rule: v.rule, vrf: out.vrf });
        this.L("out", 4, v.why);
      }
      if (!how.own) this.L("out", 3, `TTL is now ${ip.ttl}. ${r.code === "C" ? "The destination is on a connected network." : `Next hop ${nh} out of ${out.id}.`}`);
      else this.L("out", 3, r.code === "C" ? `${ip.dst} is on the same subnet as ${out.id}.` : `${ip.dst} is on another network: send to ${CODE[r.code] === "default gateway" ? "the default gateway" : "next hop"} ${nh}.`);
      this.resolve(n, out, nh, ip, f);
    }
    policy(n, inI, out, ip) {
      const l4 = ip.l4 || {};
      const key = (s, d, sp, dp) => [ip.proto, s, d, sp || 0, dp || 0].join(",");
      const fwd = key(ip.src, ip.dst, l4.sport || l4.id, l4.dport || l4.id),
        rev = key(ip.dst, ip.src, l4.dport || l4.id, l4.sport || l4.id);
      if (n.sessions.has(rev)) return { ok: true, session: true, why: `Reply to an open session (policy ${n.sessions.get(rev)}): permitted.` };
      if (n.sessions.has(fwd)) return { ok: true, session: true, why: "Existing session: permitted." };
      const vd = out.vrf;
      const match = (m, v) => !m || m === "any" || (/^\d+$/.test(m) ? String(v.vlan) === m : /\//.test(m) ? inNet(v.ip, m.split("/")[0], +m.split("/")[1]) : v.ip === m);
      const list = (n.policy.rules || []).filter((r) => r.on !== false && (!r.vdom || r.vdom === vd));
      for (const r of list) {
        if (!match(r.src, { ip: ip.src, vlan: inI && inI.vlan }) || !match(r.dst, { ip: ip.dst, vlan: out.vlan })) continue;
        if (r.svc && r.svc !== "any") {
          const a = APPS[r.svc];
          if (a ? a.proto !== ip.proto || (a.port && a.port !== l4.dport) : String(l4.dport) !== String(r.svc)) continue;
        }
        if (r.action === "deny") return { ok: false, rule: r.id, why: `Firewall policy ${r.id} denies ${ip.src} → ${ip.dst} (${inI ? inI.id : "local"} to ${out.id}).` };
        n.sessions.set(fwd, r.id);
        return { ok: true, rule: r.id, why: `Firewall policy ${r.id} permits it: a session is opened.` };
      }
      if (n.policy.def === "deny") return { ok: false, rule: 0, why: `No policy matches ${inI ? inI.id : "local"} → ${out.id}: implicit deny (policy 0).` };
      n.sessions.set(fwd, "assumed");
      return { ok: true, assumed: true, why: "Permitted by assumption: no FortiGate policy table is loaded for this unit." };
    }
    resolve(n, i, nh, ip, f) {
      if (!this.net.ifUp(n, i)) return this.drop(1, `${i.id} is down.`, "ifdown", { iface: i.id });
      const mac = n.arp.get(i.id + "|" + nh);
      if (mac) {
        this.L("out", 2, `ARP table: ${nh} is at ${mac}. New Ethernet header, source ${i.mac}.`);
        return this.link(n, i, { src: i.mac, dst: mac, et: "IPv4", ip }, f);
      }
      const k = n.id + "|" + i.id + "|" + nh;
      const asked = this.wait.has(k);
      if (this.opt.glean && (n.kind === "router" || n.kind === "switch")) {
        this.wait.set(k, this.wait.get(k) || []);
        this.drop(2, `${nh} is not in the ARP table. IOS drops this packet and sends an ARP request, so the next one gets through.`, "arpfirst", { iface: i.id, nh });
      } else {
        this.L("out", 2, `${nh} is not in the ARP table: hold the packet and ask who has ${nh}.`);
        if (!asked) this.wait.set(k, []);
        this.wait.get(k).push({ ip, flow: f, ev: this.ev.n });
        this.ev.st = "buffer";
      }
      if (asked) return;
      const ev = this.ev;
      this.ev = { ...ev, n: ++this.evs, par: ev.n, type: "ARP", in: [], out: [], outs: [], fin: null, fout: null, st: "origin", why: "", route: null, last: null, cable: null, inPort: null };
      this.push(this.ev);
      this.L("out", 2, `ARP request, broadcast: who has ${nh}? Tell ${i.ip}.`);
      this.link(n, i, { src: i.mac, dst: BCAST, et: "ARP", arp: { op: "request", smac: i.mac, sip: i.ip, tmac: "0000.0000.0000", tip: nh } }, f);
      this.ev = ev;
    }
    link(n, i, fr, f) {
      if (i.svi != null) return this.bridge(n, i.svi, fr, f, null);
      if (i.port == null) return this.drop(2, `${i.id} has no port to send on.`, "nocable", { port: i.id });
      const fr2 = { ...fr, tag: i.tag };
      if (i.tag != null) this.L("out", 2, `802.1Q tag ${i.tag} for ${i.id}.`);
      this.emit(n, i.port, fr2, f);
    }

    /* ---- the overlay */
    encap(n, vrf, r, ip, f, how) {
      const net = this.net;
      const peer = net.nodes.get(r.peers[hash(ip.src + ip.dst) % r.peers.length]);
      const t = net.tunnel(n, peer);
      if (!t) return this.drop(3, `The OMP route points at ${peer.id} and no tunnel to it is up.`, "tunnel", { peer: peer.id, vrf });
      const a = n.ifs.get(t.src.iface),
        b = peer.ifs.get(t.dst.iface);
      if (!ip.src) {
        const lo = [...n.ifs.values()].find((i) => i.vrf === vrf && i.ip && i.port != null) || [...n.ifs.values()].find((i) => i.vrf === vrf && i.ip);
        ip = { ...ip, src: lo ? lo.ip : a.ip };
      }
      this.ev.tunnel = { to: peer.id, color: t.src.color, far: t.dst.color, src: a.ip, dst: b.ip };
      this.L("out", 3, `The route came over OMP from ${peer.id}: IPsec tunnel on ${t.src.color}${t.dst.color !== t.src.color ? " to " + t.dst.color : ""}, label for ${vrfName(n, vrf)}.`);
      const outer = {
        src: a.ip,
        dst: b.ip,
        ttl: 255,
        proto: "UDP",
        tos: ip.tos,
        id: ip.id,
        size: ip.size + 78,
        l4: { sport: 12346, dport: 12346 },
        esp: { vpn: vrf, color: t.src.color },
        inner: ip,
      };
      this.L("out", 3, `Outer header ${a.ip} → ${b.ip}, UDP 12346, ESP. The original packet is encrypted inside.`);
      let nh = b.ip;
      if (!inNet(b.ip, a.ip, a.len)) {
        const s = net.staticsOf(n, "0").find((s) => inNet(b.ip, s.net, s.len) && inNet(s.via, a.ip, a.len));
        if (!s) return this.drop(3, `No VPN 0 route out of ${a.id} towards ${b.ip}.`, "noroute", { vrf: "0", dst: b.ip });
        nh = s.via;
      }
      this.ev.nh = nh;
      this.ev.outIf = a.id;
      this.L("out", 3, `VPN 0: next hop ${nh} out of ${a.id}.`);
      this.resolve(n, a, nh, outer, f);
    }
    decap(n, i, ip, f) {
      const vrf = ip.esp.vpn,
        inner = ip.inner;
      this.ev.decap = { vrf, color: ip.esp.color };
      this.L("in", 3, `The outer destination is this edge's ${ip.esp.color} transport address: decrypt, and the label says ${vrfName(n, vrf)}.`);
      this.L("in", 3, `Inner packet ${inner.src} → ${inner.dst}, TTL ${inner.ttl}.`);
      if (this.local(n, vrf, inner.dst)) return this.deliver(n, i, inner, f, vrf);
      if (inner.ttl <= 1) {
        this.drop(3, "TTL would reach 0: the packet is discarded and ICMP time exceeded goes back.", "ttl");
        return this.icmpError(n, vrf, null, inner, "time-exceeded", f);
      }
      this.route(n, vrf, { ...inner, ttl: inner.ttl - 1 }, f, { in: i });
    }

    /* ---- the packet has arrived: answer it, or finish the flow */
    deliver(n, i, ip, f, vrf) {
      const ev = this.ev,
        v = vrf || i.vrf,
        l4 = ip.l4;
      const back = (l4b, extra) => ({ src: ip.dst, dst: ip.src, ttl: n.kind === "host" ? 128 : 255, proto: ip.proto, tos: ip.tos, id: ip.id + 1, size: ip.size, l4: l4b, ...(extra || {}) });
      const home = n.id === f.src;
      ev.st = "accept";
      if (ip.proto === "ICMP") {
        if (l4.type === "echo") {
          this.L("in", 3, `ICMP echo request, sequence ${l4.seq}: it has arrived.`);
          this.L("out", 3, "ICMP echo reply goes back to the sender.");
          return this.route(n, v, back({ type: "reply", id: l4.id, seq: l4.seq }), f, { own: true });
        }
        if (!home) return;
        if (l4.type === "reply") {
          this.L("in", 3, "ICMP echo reply: the ping succeeded.");
          return this.finish(f, "ok", "", ip);
        }
        this.L("in", 3, `ICMP ${l4.type === "time-exceeded" ? "time exceeded" : "destination unreachable"} from ${ip.src}.`);
        if (l4.type === "port-unreachable") this.refused(f, ip);
        return this.finish(f, "fail", f.why || `${ip.src} answered ${l4.type === "time-exceeded" ? "time exceeded in transit" : "destination unreachable"}.`, ip);
      }
      const app = APPS[f.app] || {};
      if (ip.proto === "UDP") {
        this.L("in", 4, `UDP port ${l4.dport}${home ? "" : ": the datagram is handed to the service"}.`);
        if (home) {
          this.L("in", 7, `${f.app} answer: ${l4.info || "response"}.`);
          return this.finish(f, "ok", "", ip);
        }
        if (n.closed.has(String(l4.dport))) {
          this.L("in", 4, `Nothing listens on UDP ${l4.dport}.`);
          return this.icmpError(n, v, i, ip, "port-unreachable", f);
        }
        if (app.oneWay) {
          f.oneWayOk = true;
          this.L("in", 7, `${f.app}: delivered. This protocol has no answer.`);
          return;
        }
        this.L("out", 7, `${f.app} answers: ${app.ans || "response"}.`);
        return this.route(n, v, back({ sport: l4.dport, dport: l4.sport, info: app.ans }), f, { own: true });
      }
      /* TCP: the handshake, then one exchange */
      this.L("in", 4, `TCP ${l4.flags} on port ${l4.dport}, sequence ${l4.seq}.`);
      const rev = (flags, o) => back({ sport: l4.dport, dport: l4.sport, flags, seq: l4.ack || 0, ack: l4.seq + 1, ...(o || {}) });
      if (l4.flags === "SYN") {
        if (n.closed.has(String(l4.dport)) || (n.kind !== "host" && ![22, 443].includes(l4.dport))) {
          this.L("out", 4, `Nothing listens on TCP ${l4.dport}: reset.`);
          return this.route(n, v, rev("RST"), f, { own: true });
        }
        this.L("out", 4, "The port is open: SYN-ACK.");
        return this.route(n, v, rev("SYN-ACK"), f, { own: true });
      }
      if (l4.flags === "RST") this.refused(f, ip);
      if (l4.flags === "RST") return this.finish(f, "fail", `${ip.src} refused the connection on TCP ${l4.sport}.`, ip);
      if (l4.flags === "SYN-ACK") {
        f.connected = this.t;
        this.L("out", 4, "The connection is open: ACK" + (app.ask ? ` with the first request, ${app.ask}.` : "."));
        if (!app.ask && !app.ans) this.finish(f, "ok", "", ip);
        return this.route(n, v, rev(app.ask ? "PSH-ACK" : "ACK", { info: app.ask }), f, { own: true });
      }
      if (home) {
        this.L("in", 7, `${f.app}: ${l4.info || "data"}.`);
        return this.finish(f, "ok", "", ip);
      }
      if (app.ans) {
        if (l4.info) this.L("in", 7, `${f.app}: ${l4.info}.`);
        this.L("out", 7, `${f.app} answers: ${app.ans}.`);
        return this.route(n, v, rev("PSH-ACK", { info: app.ans }), f, { own: true });
      }
    }
    /* the far end is there and says no: nothing on the way is at fault */
    refused(f, ip) {
      if (f.dropAt) return;
      const at = this.events.find((e) => e.flow === f.id && e.st === "accept" && e.at !== f.src);
      Object.assign(f, { code: "refused", dropAt: at ? at.at : null, dropEv: at ? at.n : null, info: { port: f.dport, proto: f.proto } });
    }
    finish(f, st, why, ip) {
      if (f.status !== "progress") return;
      f.status = st;
      f.why = why;
      f.done = this.t;
      f.answer = ip ? { from: ip.src, ttl: ip.ttl, type: ip.l4 && ip.l4.type } : null;
    }
    icmpError(n, vrf, i, ip, type, f) {
      if (!ip.src || (ip.proto === "ICMP" && !["echo", "reply"].includes(ip.l4.type)) || ip.esp) return;
      const src = (i && i.vrf === vrf && i.ip) || ([...n.ifs.values()].find((x) => x.vrf === vrf && x.ip && this.net.ifUp(n, x)) || {}).ip;
      if (!src) return;
      const st = this.ev.st,
        why = this.ev.why;
      this.L("out", 3, `ICMP ${type.replace(/-/g, " ")} to ${ip.src}.`);
      this.route(n, vrf, { src, dst: ip.src, ttl: 255, proto: "ICMP", tos: 0, id: ip.id + 7, size: 56, l4: { type, id: ip.l4.id || 0, seq: ip.l4.seq || 0 } }, f, { own: true });
      this.ev.st = st;
      this.ev.why = why;
    }
  }

  function typeOf(fr) {
    if (fr.et === "ARP") return "ARP";
    if (fr.ip.esp) return "IPsec";
    return fr.ip.proto;
  }
  function vrfName(n, v) {
    if (n.kind === "fw") return "VDOM " + v;
    if (n.kind === "host") return "the host's table";
    if (n.kind === "router") return "VPN " + v;
    return "the routing table";
  }
  function defaultVrf(n) {
    const s = new Set([...n.ifs.values()].filter((i) => i.ip).map((i) => i.vrf));
    if (n.kind === "fw") return s.has("SERVICE") ? "SERVICE" : [...s][0];
    return s.has("1") ? "1" : s.has("0") ? "0" : [...s][0] || "0";
  }
  function srcFor(n, out) {
    return out.ip;
  }

  /* ------------------------------------------------------------------ tools built on one run */
  function ping(net, src, dst, o) {
    const opt = o || {},
      out = [];
    for (let k = 0; k < (opt.count || 4); k++) {
      const r = new Run(net, { record: false, ...(opt.run || {}) });
      const f = r.send({ src, dst, vrf: opt.vrf, app: "PING", ttl: opt.ttl || 255, seq: k + 1, size: opt.size });
      r.drain();
      out.push({ ok: f.status === "ok", why: f.why, ms: r.t, ttl: f.answer ? f.answer.ttl : null, from: f.answer ? f.answer.from : null, type: f.answer ? f.answer.type : null, at: f.dropAt });
    }
    return out;
  }
  function traceroute(net, src, dst, o) {
    const opt = o || {},
      hops = [];
    for (let ttl = 1; ttl <= (opt.max || 30); ttl++) {
      const r = new Run(net, { record: false });
      const f = r.send({ src, dst, vrf: opt.vrf, app: "PING", ttl, probe: true });
      r.drain();
      if (f.status === "ok") {
        hops.push({ ttl, ip: dst, ms: r.t, done: true });
        return { ok: true, hops };
      }
      const a = f.answer;
      hops.push({ ttl, ip: a && a.type === "time-exceeded" ? a.from : null, ms: r.t, why: f.why, at: f.dropAt });
      if (a && a.type !== "time-exceeded") return { ok: false, hops, why: f.why };
      if (!a && hops.length > 2 && !hops[hops.length - 2].ip) return { ok: false, hops, why: f.why };
    }
    return { ok: false, hops, why: "The hop limit was reached." };
  }
  function check(net, src, dst, app, vrf) {
    const r = new Run(net, { record: false });
    const f = r.send({ src, dst, app: app || "PING", vrf });
    r.drain();
    return { ok: f.status === "ok", why: f.why, at: f.dropAt || null, ms: r.t };
  }

  return { Net, Run, APPS, CODE, BCAST, ping, traceroute, check, typeOf, vrfName, defaultVrf, ip2n, n2ip, ipOk, netOf, inNet, maskOf, peer31, macFor, hash };
});
