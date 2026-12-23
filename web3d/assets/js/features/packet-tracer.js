/* Packet tracer: the path a packet really takes, worked out from the configuration */
"use strict";

/* ------------------------------------------------------------------ packet tracer
   The traffic-flow view walks a list of hops somebody wrote by hand. This one works the
   path out the way a router does it: an address, a routing table, a longest-prefix match,
   a next hop resolved on a Layer-2 segment, and the same thing again at the next device.
   Every decision comes from the configuration the console holds (interfaces, addresses,
   VRFs, statics, shut state, VLANs, trunks) plus the control plane the LLD describes
   (OSPF between the DC edges and the firewalls, OMP between the SD-WAN edges). Each hop
   says which of those decided it, so nothing here is a drawing of a path: change the
   configuration in the console and the path moves, or stops where it now stops.

   Provenance on every route, shown in the panel:
     C  connected    the address on an interface in this VRF
     S  static       ip route in this VRF (the LLD's statics, or one you typed)
     O  OSPF         learned from a neighbour over an adjacency the LLD names
     m  OMP          learned from another SD-WAN edge over the overlay
     S* default      the underlay switch's only exit: the transport firewall
   Addresses marked "from the /31" are the far end of a point-to-point link: a /31 has
   exactly two addresses and the workbook gives one of them, so the other is arithmetic,
   not a guess. The panel marks those, and any route it could not resolve, in the open. */
const PT = (() => {
  const CLI_KINDS = new Set(["router", "usw", "asw", "fw"]);
  const isSw = (o) => o.kind === "asw" || o.kind === "usw";
  const isFw = (o) => o.kind === "fw";
  const isRt = (o) => o.kind === "router";
  /* a stack or an HA pair has one configuration, held by whichever member the console built
     it on: work from that one, so both members read the same interfaces */
  const own = (d) => (d && !d.cfg && d.twin && d.twin.cfg ? d.twin : d);

  /* ---- IPv4 */
  const ip2n = (s) => String(s || "").split(".").reduce((a, x) => a * 256 + (+x || 0), 0);
  const n2ip = (n) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join(".");
  const ipOk = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(s || "")) && String(s).split(".").every((x) => +x < 256);
  const maskOf = (l) => n2ip(l ? 2 ** 32 - 2 ** (32 - l) : 0);
  const netOf = (ip, l) => {
    const n = ip2n(ip);
    return n2ip(n - (n % 2 ** (32 - l)));
  };
  const inNet = (ip, net, l) => ipOk(ip) && netOf(ip, l) === netOf(net, l);
  const peer31 = (ip) => {
    const n = ip2n(ip);
    return n2ip(n % 2 ? n - 1 : n + 1);
  };

  /* ---- interface names, the same normalisation the console uses */
  const IFT = [
    ["GigabitEthernet", "G", "Gi"],
    ["TenGigabitEthernet", "Te", "Te"],
    ["Port-channel", "Po", "Po"],
    ["Vlan", "Vlan", "Vl"],
    ["Loopback", "Lo", "Lo"],
  ];
  const typeOf = (k) =>
    IFT.find((t) => k.startsWith(t[1]) && /^\d/.test(k.slice(t[1].length))) || null;
  const longName = (k) => {
    const t = typeOf(k);
    return t ? t[0] + k.slice(t[1].length) : k;
  };
  const ciscoKey = (s) => {
    const m = /^([a-z-]+)\s*(\d[\d/.]*)$/i.exec(String(s).trim());
    if (!m) return null;
    const pre = m[1].toLowerCase(),
      t = IFT.filter((x) => x[0].toLowerCase().startsWith(pre) || x[1].toLowerCase() === pre);
    return t.length === 1 ? t[0][1] + m[2] : null;
  };
  const fwKey = (s) => {
    const k = String(s).toLowerCase().replace(/\s+/g, "");
    return /^[a-z][\w.-]*$/.test(k) ? k : null;
  };
  const ikey = (o, name) => (isFw(o) ? fwKey(name) : ciscoKey(name));

  /* ---- VLAN lists on a trunk */
  function parseVl(s) {
    const out = new Set();
    for (const part of String(s).split(",")) {
      const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
      if (!m) continue;
      const a = +m[1],
        b = m[2] ? +m[2] : a;
      for (let v = a; v <= Math.min(b, 4094); v++) if (v >= 1) out.add(v);
    }
    return out;
  }
  const allows = (i, v) => i.allowed == null || i.allowed === "all" || i.allowed.has(v);

  /* ---- which device a port belongs to, and whether that port is up */
  const linkOf = (m, p) => (p && p._link) || null;
  function portUp(m, p) {
    if (!p) return false;
    if (p.st !== "Active" && p.st !== "Backup") return false;
    const L = linkOf(m, p);
    if (L && SIMX && SIMX.linkDown(L)) return false;
    return true;
  }
  const ifaceOf = (m, portName) => {
    const o = own(m);
    return o && o.cfg ? o.cfg.ifs.get(ikey(o, portName)) : null;
  };

  /* ---- the Layer-3 view of one device: addresses, VRF/VDOM, and the port each sits on */
  const model = new Map(); // device name -> {o, ifs: Map(key -> iface)}
  function ifModel(d) {
    const o = own(d);
    if (!o || !o.name) return { o: o || {}, ifs: new Map() };
    const n = o.name;
    if (model.has(n)) return model.get(n);
    const ifs = new Map();
    if (!o.cfg) {
      const empty = { o, ifs };
      model.set(n, empty);
      return empty;
    }
    for (const i of o.cfg.ifs.values()) {
      const m = {
        k: i.k,
        ip: i.ip || null,
        len: i.len || null,
        vrf: i.vrf || null,
        vdom: null,
        shut: !!i.shut,
        mode: i.mode || null,
        vlan: i.vlan != null ? i.vlan : null,
        allowed: i.allowed,
        port: null,
        tag: null,
        svi: null,
        src: "config",
        i,
      };
      if (/^Vlan\d+$/.test(i.k)) {
        m.svi = +i.k.slice(4);
        m.tag = m.svi;
      } else if (i.k.includes(".")) {
        m.port = i.k.split(".")[0];
        m.tag = +i.k.split(".")[1];
      } else if (i.phys) m.port = i.k;
      ifs.set(i.k, m);
    }
    /* a FortiGate holds its Layer-3 interfaces per VLAN on a physical port: the port mapping
       says which VLANs each port carries (Port10 = 4,5 to the CE, Port3 = the server trunk) */
    if (isFw(o))
      for (const p of o.ports) {
        const vs = typeof p.vlan === "number" ? [p.vlan] : /^[\d,\s-]+$/.test(String(p.vlan || "")) ? [...parseVl(String(p.vlan))] : [];
        for (const v of vs) {
          const k = "vlan" + v;
          if (ifs.has(k)) {
            ifs.get(k).port = ifs.get(k).port || p.p;
            continue;
          }
          ifs.set(k, {
            k,
            ip: null,
            len: null,
            vrf: null,
            vdom: null,
            shut: false,
            mode: null,
            vlan: v,
            allowed: null,
            port: p.p,
            tag: v,
            svi: null,
            src: "config",
            i: null,
            derived: true,
          });
        }
      }
    const rec = { o, ifs };
    model.set(n, rec);
    return rec;
  }
  const ifsOf = (d) => ifModel(d).ifs;
  const addrsOf = (d) => [...ifsOf(d).values()].filter((i) => i.ip && !i.shut);
  function l3OnPort(d, port, tag) {
    const cand = [...ifsOf(d).values()].filter(
      (i) => i.port === port && (i.ip || i.derived || i.tag != null || (isSw(d) && i.mode === "routed"))
    );
    if (!cand.length) return null;
    const withIp = cand.filter((i) => i.ip);
    if (withIp.length === 1 && !withIp[0].tag) return withIp[0];
    const byTag = cand.find((i) => i.tag === tag);
    if (byTag) return byTag;
    return withIp.length === 1 ? withIp[0] : cand.find((i) => i.ip) || cand[0];
  }

  /* ---- a Layer-2 segment: everything one VLAN reaches, and the devices it crosses */
  const segCache = new Map();
  function switchPorts(o) {
    const out = [];
    for (const m of o.twin ? [o, o.twin] : [o]) for (const p of m.ports) out.push([m, p]);
    return out;
  }
  /* a routed port is a Layer-3 boundary: it carries no VLAN, so the Layer-2 walk stops there */
  const carries = (i, tag) =>
    i && !i.shut && ((i.mode === "trunk" && allows(i, tag)) || (i.mode === "access" && i.vlan === tag));

  /* walk the segment that starts at a port of a switch or at an interface of a router. The
     walk follows the cables and the VLAN membership, and returns every Layer-3 interface it
     touches plus the devices it crossed (which is what the packet is drawn along). */
  function segment(startDev, startKey) {
    const sd = own(startDev),
      si = ifsOf(sd).get(startKey);
    if (!si) return { att: [], path: [], vlan: null };
    const key = sd.name + "|" + startKey + "|" + (si.tag ?? "");
    if (segCache.has(key)) return segCache.get(key);
    const att = [],
      path = [],
      seen = new Set(),
      q = [];
    const push = (d, port, tag) => {
      const k = own(d).name + "|" + port + "|" + tag;
      if (seen.has(k)) return;
      seen.add(k);
      q.push({ d: own(d), port, tag });
    };
    const addAtt = (d, i) => {
      if (!i) return;
      if (!att.some((x) => x.d === d && x.i === i)) att.push({ d, i });
    };
    /* an interface with no port (an SVI or a loopback): the segment is that switch's VLAN */
    if (!si.port) {
      if (si.svi == null) {
        segCache.set(key, { att: [{ d: sd, i: si }], path: [], vlan: null });
        return segCache.get(key);
      }
      addAtt(sd, si);
      for (const [m, p] of switchPorts(sd)) {
        const i2 = ifaceOf(m, p.p);
        if (!i2 || i2.shut) continue;
        if (i2.mode === "access" && i2.vlan === si.svi && portUp(m, p)) push(m, p.p, si.svi);
        if (i2.mode === "trunk" && allows(i2, si.svi) && portUp(m, p)) push(m, p.p, si.svi);
      }
      segCache.set(key, { att, path, vlan: si.svi });
      return segCache.get(key);
    }
    /* a switch port in access or trunk mode is not an address: only an SVI or a routed port
       is, so the port the walk starts from is not added as one */
    if (!(isSw(sd) && si.mode !== "routed")) addAtt(sd, si);
    push(sd, si.port, si.tag);
    while (q.length) {
      const s = q.shift();
      const p = s.d.ports.find((x) => x.p === s.port);
      const L = p && p._link;
      if (!L || !portUp(s.d, p)) continue;
      const far = L.a === s.d || own(L.a) === s.d ? [L.b, L.pb] : [L.a, L.pa];
      const d2 = own(far[0]),
        p2 = far[1];
      if (!d2 || !d2.cfg) continue;
      path.push({ d: s.d, port: s.port, to: d2, toPort: p2 });
      const i2 = ifaceOf(d2, p2);
      if (!i2) continue;
      const sw = isSw(d2) && i2.mode !== "routed";
      if (!sw) {
        /* a router or a firewall port: the VLAN sub-interface for this tag, or the only
           address on the port when the port is not trunked */
        const a = l3OnPort(d2, p2, s.tag);
        if (a && !a.shut) addAtt(d2, a);
        continue;
      }
      if (i2.shut) continue;
      const tag = s.tag != null ? s.tag : i2.mode === "access" ? i2.vlan : null;
      if (tag == null) continue;
      if (i2.mode === "access" && i2.vlan !== tag) continue;
      if (i2.mode === "trunk" && !allows(i2, tag)) continue;
      const svi = ifsOf(d2).get("Vlan" + tag);
      if (svi && !svi.shut) addAtt(d2, svi);
      for (const [m, p3] of switchPorts(d2)) {
        if (m === s.d && p3.p === s.port) continue;
        const i3 = ifaceOf(m, p3.p);
        if (!i3 || !carries(i3, tag) || !portUp(m, p3)) continue;
        push(m, p3.p, tag);
      }
    }
    const out = { att, path, vlan: si.tag };
    segCache.set(key, out);
    return out;
  }

  /* the broadcast domain of one VLAN inside a switch, entered from one of its ports: this is
     what a host's frame does when it leaves its access port */
  function vlanDomain(sw, vlan, skipPort) {
    const att = [], path = [];
    const s0 = own(sw);
    const seen = new Set();
    const q = [];
    const push = (d, port, tag) => {
      const k = own(d).name + "|" + port + "|" + tag;
      if (seen.has(k)) return;
      seen.add(k);
      q.push({ d: own(d), port, tag });
    };
    const addAtt = (d, i) => {
      if (i && !att.some((x) => x.d === d && x.i === i)) att.push({ d, i });
    };
    const svi = ifsOf(s0).get("Vlan" + vlan);
    if (svi && !svi.shut) addAtt(s0, svi);
    for (const [m, p] of switchPorts(s0)) {
      if (m === s0 && p.p === skipPort) continue;
      const i = ifaceOf(m, p.p);
      if (!i || i.shut || !carries(i, vlan) || !portUp(m, p)) continue;
      push(m, p.p, vlan);
    }
    while (q.length) {
      const s = q.shift();
      const p = s.d.ports.find((x) => x.p === s.port);
      const L = p && p._link;
      if (!L || !portUp(s.d, p)) continue;
      const far = L.a === s.d || own(L.a) === s.d ? [L.b, L.pb] : [L.a, L.pa];
      const d2 = own(far[0]), p2 = far[1];
      if (!d2 || !d2.cfg) continue;
      path.push({ d: s.d, port: s.port, to: d2, toPort: p2 });
      const i2 = ifaceOf(d2, p2);
      if (!i2) continue;
      const sw2 = isSw(d2) && i2.mode !== "routed";
      if (!sw2) {
        const a = l3OnPort(d2, p2, s.tag);
        if (a && !a.shut) addAtt(d2, a);
        continue;
      }
      if (i2.shut) continue;
      if (i2.mode === "access" && i2.vlan !== s.tag) continue;
      if (i2.mode === "trunk" && !allows(i2, s.tag)) continue;
      const s2 = ifsOf(d2).get("Vlan" + s.tag);
      if (s2 && !s2.shut) addAtt(d2, s2);
      for (const [m, p3] of switchPorts(d2)) {
        if (m === s.d && p3.p === s.port) continue;
        const i3 = ifaceOf(m, p3.p);
        if (!i3 || !carries(i3, s.tag) || !portUp(m, p3)) continue;
        push(m, p3.p, s.tag);
      }
    }
    return { att, path, vlan };
  }

  /* ---- the far end of a point-to-point link, from the one address the workbook gives */
  function deriveAddresses() {
    const seenSeg = new Set();
    for (const n in devs) {
      const d = devs[n];
      if (own(d) !== d || !d.cfg || !CLI_KINDS.has(d.kind)) continue;
      for (const i of ifsOf(d).values()) {
        if (!i.port && i.svi == null) continue;
        const seg = segment(d, i.k);
        const k = seg.att.map((x) => x.d.name + "|" + x.i.k).sort().join("~");
        if (seenSeg.has(k)) continue;
        seenSeg.add(k);
        /* only a real point-to-point segment has a known far end: exactly two Layer-3
           interfaces on it. Anything wider is a shared segment and gets no invented address. */
        if (seg.att.length !== 2) continue;
        /* both ends have to be on the same tag: an untagged router port and a tagged VLAN on
           the same switch port are not one point-to-point link */
        const tags = new Set(seg.att.map((x) => x.i.tag == null ? "-" : String(x.i.tag)));
        if (tags.size !== 1) continue;
        const known = seg.att.filter((x) => x.i.ip && (x.i.len === 31 || x.i.len === 30));
        if (known.length !== 1) continue;
        const src = known[0];
        const open = seg.att.filter((x) => !x.i.ip);
        const base = ip2n(netOf(src.i.ip, 30));
        const usable =
          src.i.len === 31
            ? [peer31(src.i.ip)]
            : [n2ip(base + 1), n2ip(base + 2)].filter((x) => x !== src.i.ip);
        for (const a of open) {
          if (!usable.length) break;
          a.i.ip = usable.shift();
          a.i.len = src.i.len;
          a.i.src = "p2p";
          a.i.learnedFrom = src.d.name + " " + src.i.k;
        }
      }
    }
  }

  /* ---- VRF and VDOM: the same thing on two platforms, and the table each one keeps */
  const VRF_NAME = { 0: "VPN 0 · transport", 1: "VPN 1 · service", 500: "VPN 500 · management" };
  const VDOM_VLAN = {}; // "site|vlan" -> vdom, filled from the LLD
  function vdomOf(d, vlan) {
    return VDOM_VLAN[(d && d.site ? d.site.key : "") + "|" + vlan] || null;
  }
  const vrfKey = (d, i) => {
    if (!i) return "0";
    if (isFw(d)) return i.vdom || vdomOf(d, i.tag) || "?";
    return i.vrf == null ? "0" : String(i.vrf);
  };
  const vrfLabel = (d, k) => {
    if (isFw(d)) return k === "?" ? "VDOM not in the LLD" : "VDOM " + k;
    return VRF_NAME[k] || "VRF " + k;
  };

  /* ---- the LLD, read for the things the workbook does not carry: which VDOM a VLAN is in,
     which gateways the firewall holds, and the transport addresses of each edge */
  function seedLld() {
    for (const siteKey in LFW || {})
      for (const block of LFW[siteKey]) {
        const fw = Object.values(devs).find(
          (d) => d.kind === "fw" && own(d) === d && d.site.key === siteKey && !d.ghost
        );
        if (!fw) continue;
        for (const row of block[3] || []) {
          /* the VLANs are named in the first cell, except where the first cell is a label
             ("Server VLANs") and the numbers are in the second */
          const first = String(row[0]).replace(/\([^)]*\)/g, " ");
          const cell = /\d/.test(first) ? first : /vlan/i.test(first) ? String(row[1] || "") : "";
          const vs = parseVl(cell.replace(/[^\d,-\s]/g, " "));
          for (const v of vs) {
            VDOM_VLAN[siteKey + "|" + v] = block[0].toUpperCase();
            const vi = ifsOf(fw).get("vlan" + v);
            if (vi) vi.vdom = block[0].toUpperCase();
          }
        }
        /* a /31 the LLD gives to a firewall VLAN that the workbook leaves blank: the firewall
           takes the high address, the underlay switch on the same VLAN the low one */
        let cidr = null,
          firstRow = null;
        for (const r of block[3] || []) {
          const m = /(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})/.exec(String(r[1] == null ? "" : r[1]));
          if (m && !firstRow) firstRow = r;
          if (m) {
            cidr = m;
            break;
          }
        }
        if (!cidr) continue;
        const vlanM = /VLAN\s+(\d+)/i.exec(String((firstRow && firstRow[0]) || ""));
        if (!vlanM) continue;
        const vlan = vlanM[1];
        const fi = ifsOf(fw).get("vlan" + vlan);
        if (fi && !fi.ip) {
          fi.ip = peer31(cidr[1]);
          fi.len = +cidr[2];
          fi.src = "lld";
          const usw = Object.values(devs).find((d) => d.kind === "usw" && own(d) === d && d.site.key === siteKey);
          if (usw) {
            const k = "Vlan" + vlan;
            if (!ifsOf(usw).has(k))
              ifsOf(usw).set(k, {
                k, ip: cidr[1], len: +cidr[2], vrf: null, vdom: null, shut: false,
                mode: null, vlan: +vlan, allowed: null, port: null, tag: +vlan, svi: +vlan,
                src: "lld", i: null, derived: true,
              });
          }
        }
      }
    /* the IP list's gateway column says who holds the gateway of each VLAN. At a DC that is
       the firewall's service VDOM; at a site it is the CE, which already has it. */
    const gwSeen = new Set();
    for (const e of eps) {
      const gw = e.rec && e.rec.gw;
      if (!gw || !e.site || e.vlan == null || gwSeen.has(e.site.key + "|" + e.vlan)) continue;
      gwSeen.add(e.site.key + "|" + e.vlan);
      const holders = [];
      for (const n in devs) {
        const d = devs[n];
        if (own(d) !== d || !d.cfg) continue;
        for (const i of ifsOf(d).values()) if (i.ip === gw) holders.push([d, i]);
      }
      if (holders.length) continue;
      const site = sites[e.site.key],
        fw = site.devices.find((d) => d.kind === "fw" && own(d) === d && !d.ghost);
      const mask = e.rec.mask ? e.rec.mask : "255.255.255.0";
      const len = mask.split(".").reduce((a, x) => a * 256 + +x, 0).toString(2).split("1").length - 1;
      if (fw) {
        const k = "vlan" + e.vlan;
        let i = ifsOf(fw).get(k);
        const vd = vdomOf(fw, e.vlan);
        if (!i)
          ifsOf(fw).set(k, { k, ip: gw, len, vrf: null, vdom: vd, shut: false, mode: null, vlan: e.vlan, allowed: null, port: null, tag: e.vlan, svi: null, src: "iplist", i: null, derived: true });
        else if (!i.ip) {
          i.vdom = vd;
          i.ip = gw;
          i.len = len;
          i.src = "iplist";
        }
      }
    }
  }

  /* Where the cable path between a firewall VLAN and the edge sub-interface of the same VLAN is
     not in the workbook, the LLD still says they are one segment (VLAN 8 to CE01 VPN 1). Pair
     them by VLAN number: the far end of the /31 is arithmetic, not a guess. */
  function pairFirewallVlans() {
    for (const n in devs) {
      const d = devs[n];
      if (!isFw(d) || own(d) !== d || !d.cfg) continue;
      for (const i of ifsOf(d).values()) {
        if (i.ip || i.tag == null) continue;
        for (const other of Object.values(devs)) {
          if (other.kind !== "router" || own(other) !== other || !other.cfg || other.site.key !== d.site.key) continue;
          for (const o of ifsOf(other).values()) {
            if (!o.ip || o.len !== 31 || o.tag !== i.tag) continue;
            i.ip = peer31(o.ip);
            i.len = 31;
            i.src = "p2p";
            i.learnedFrom = other.name + " " + o.k;
            break;
          }
          if (i.ip) break;
        }
      }
    }
  }

  /* ---- routing tables: connected, static, then the two control planes the LLD names */
  const tables = new Map(); // devName -> Map(vrfKey -> [route])
  const AD = { C: 0, L: 0, S: 1, S_star: 1, O: 110, m: 251 };
  function put(tab, d, k, r) {
    let t = tab.get(d.name);
    if (!t) tab.set(d.name, (t = new Map()));
    let l = t.get(k);
    if (!l) t.set(k, (l = []));
    l.push(r);
    return l;
  }
  const connected = (d, i) => {
    if (!i.ip || i.len == null) return null;
    return {
      net: netOf(i.ip, i.len),
      len: i.len,
      code: "C",
      src: "config",
      iface: i.k,
      via: null,
      ad: AD.C,
    };
  };
  function buildTables() {
    tables.clear();
    for (const n in devs) {
      const d = devs[n];
      if (own(d) !== d || !d.cfg || !CLI_KINDS.has(d.kind)) continue;
      ifModel(d);
    }
    deriveAddresses();
    seedLld();
    pairFirewallVlans();
    for (const n in devs) {
      const d = devs[n];
      if (own(d) !== d || !d.cfg || !CLI_KINDS.has(d.kind)) continue;
      for (const i of ifsOf(d).values()) {
        const c = connected(d, i);
        if (c) put(tables, d, vrfKey(d, i), c);
      }
      for (const r of d.cfg.routes) {
        const k = isFw(d) ? "?" : String(r.vrf || "0");
        put(tables, d, k, {
          net: r.net,
          len: r.len,
          via: r.via,
          code: "S",
          src: r.user ? "typed in the console" : "lld",
          ad: AD.S,
        });
      }
    }
    seedOspf();
    seedOmp();
    seedServiceRedistribution();
    for (const [, t] of tables)
      for (const [, l] of t) l.sort((a, b) => b.len - a.len || a.ad - b.ad);
  }

  /* OSPF: an adjacency exists where two Layer-3 interfaces of the same protocol meet on one
     segment. The LLD names two: OSPF 1 area 0 on the DC underlay (the underlay switches and
     the firewalls' transport VDOM), and OSPF 1 in VPN 1 between each DC edge and the
     firewall's service VDOM. Each side learns the other's connected prefixes. */
  function seedOspf() {
    const done = new Set();
    for (const n in devs) {
      const d = devs[n];
      if (own(d) !== d || !d.cfg || !CLI_KINDS.has(d.kind)) continue;
      for (const i of ifsOf(d).values()) {
        if (!i.ip || (!i.port && i.svi == null)) continue;
        const seg = segment(d, i.k);
        const peers = seg.att.filter((x) => x.i !== i && x.i.ip && x.d !== d);
        for (const p of peers) {
          const dom = ospfDomain(d, i, p.d, p.i);
          if (!dom) continue;
          const id = [d.name, i.k, p.d.name, p.i.k].sort().join("|");
          if (done.has(id)) continue;
          done.add(id);
          learnConnected(d, vrfKey(d, i), p.d, p.i, vrfKey(p.d, p.i), dom);
          learnConnected(p.d, vrfKey(p.d, p.i), d, i, vrfKey(d, i), dom);
        }
      }
    }
  }
  /* which OSPF domain, if any, joins these two interfaces */
  function ospfDomain(a, ia, b, ib) {
    const sw = (x, i) => isSw(x) && !isFw(x);
    const usw = (x) => x.kind === "usw";
    const fwT = (x, i) => isFw(x) && vrfKey(x, i) === "TRANSPORT";
    const fwS = (x, i) => isFw(x) && vrfKey(x, i) === "SERVICE";
    if ((usw(a) || fwT(a, ia)) && (usw(b) || fwT(b, ib))) return "OSPF 1 area 0 · underlay";
    if (isRt(a) && vrfKey(a, ia) === "1" && fwS(b, ib)) return "OSPF 1 · VPN 1";
    if (isRt(b) && vrfKey(b, ib) === "1" && fwS(a, ia)) return "OSPF 1 · VPN 1";
    if (isRt(a) && vrfKey(a, ia) === "500" && usw(b)) return "OSPF 500 · management";
    if (isRt(b) && vrfKey(b, ib) === "500" && usw(a)) return "OSPF 500 · management";
    return null;
  }
  /* every prefix a device holds in a VRF, as the neighbour would hear it */
  function learnConnected(dst, dstKey, from, fromIf, fromKey, dom) {
    const t = tables.get(from.name);
    if (!t) return;
    const src = t.get(fromKey) || [];
    for (const r of src) {
      if (r.code !== "C") continue;
      put(tables, dst, dstKey, {
        net: r.net,
        len: r.len,
        via: fromIf.ip || null,
        code: "O",
        src: dom,
        peer: from.name,
        iface: r.iface,
        ad: AD.O,
      });
    }
  }

  /* OMP: every SD-WAN edge advertises what it holds in VPN 1 (and VPN 500) to every other
     edge; the next hop is the far edge's system IP and the tunnel lands on its transport
     address. This is what makes a site's users reach a DC server without a static route. */
  function seedOmp() {
    const ces = Object.values(devs).filter(
      (d) =>
        d.kind === "router" && own(d) === d && d.cfg && !d.ghost &&
        (LSITE[d.site.key] || LDC[d.name]) && !/FW/.test(d.name)
    );
    for (const src of ces) {
      const sys = systemIpOf(src);
      if (!sys) continue;
      const t = tables.get(src.name);
      if (!t) continue;
      for (const kv of ["1", "500"]) {
        const mine = (t.get(kv) || []).filter((r) => r.code === "C" || r.code === "O" || (r.code === "S" && r.len > 0));
        for (const dst of ces) {
          if (dst === src || dst.site.key === src.site.key) continue;
          for (const r of mine)
            put(tables, dst, kv, {
              net: r.net,
              len: r.len,
              via: sys,
              tloc: tlocOf(src)[0],
              tlocs: tlocOf(src),
              code: "m",
              src: "OMP from " + src.name,
              peer: src.name,
              ad: AD.m,
            });
        }
      }
    }
  }
  /* the address the tunnel is built to: the DC edges sit behind the transport firewall, a
     site edge sits on its own mpls /31 */
  /* the service-side firewall is the gateway for the servers, and it only knows what OSPF hands
     it. In the design the edge redistributes the overlay into OSPF, so the firewall learns the
     far sites' prefixes through the edge. Without this a server-to-server trace stops at its own
     gateway, which is exactly what it should not do. */
  function seedServiceRedistribution() {
    for (const ce of Object.values(devs)) {
      if (ce.kind !== "router" || own(ce) !== ce || !ce.cfg) continue;
      const t = tables.get(ce.name);
      if (!t) continue;
      const mine = (t.get("1") || []).filter((r) => r.code === "m" || r.code === "S");
      if (!mine.length) continue;
      for (const i of ifsOf(ce).values()) {
        if (!i.ip || vrfKey(ce, i) !== "1") continue;
        const seg = segment(ce, i.k);
        for (const a of seg.att) {
          if (a.d === ce || !isFw(a.d)) continue;
          const kv = vrfKey(a.d, a.i);
          for (const r of mine)
            put(tables, a.d, kv, {
              net: r.net,
              len: r.len,
              via: i.ip,
              code: "O",
              src: "OSPF 1 · redistributed from the overlay at " + ce.name,
              peer: ce.name,
              ad: AD.O,
            });
        }
      }
    }
    for (const [, t] of tables) for (const [, l] of t) l.sort((a, b) => b.len - a.len || a.ad - b.ad);
  }

  function tlocOf(ce) {
    const k = ce.site.key;
    const one = (x) => String(x || "").replace(/\/\d+$/, "");
    if (DCP[k]) return DCV[k].map(one);
    const L = LSITE[k];
    return L ? [one(L.mpls), one(L.p1)] : [ce.ip];
  }
  /* the SD-WAN system IP is the loopback the edge advertises in VPN 1 */
  function systemIpOf(ce) {
    const lo = [...ifsOf(ce).values()].find((i) => i.ip && i.len === 32 && vrfKey(ce, i) === "1");
    return lo ? lo.ip : null;
  }

  /* ---- is an interface really up: the port has a live cable, or the VLAN has a live port */
  function ifUp(d, key) {
    const i = ifsOf(d).get(key);
    if (!i || i.shut) return false;
    if (i.port) {
      const p = d.ports.find((x) => x.p === i.port) || (d.twin && d.twin.ports.find((x) => x.p === i.port));
      if (p && !portUp(d.ports.includes(p) ? d : d.twin, p)) return false;
      if (i.k.includes(".")) return ifUp(d, i.k.split(".")[0]) || !d.cfg.ifs.get(i.k.split(".")[0]);
      return true;
    }
    if (i.svi != null) {
      const s = own(d);
      return (s.twin ? [s, s.twin] : [s]).some((m) =>
        m.ports.some((p) => {
          const x = ifaceOf(m, p.p);
          return x && x.mode === "access" && x.vlan === i.svi && !x.shut && portUp(m, p);
        })
      );
    }
    return true;
  }

  /* ---- the routing table lookup: longest prefix, then the lowest administrative distance */
  function lookup(d, kv, ip) {
    const t = tables.get(d.name);
    const l = t && t.get(kv);
    if (!l) return null;
    let best = null;
    for (const r of l) {
      if (!inNet(ip, r.net, r.len)) continue;
      if (r.code === "C" && r.iface && !ifUp(d, r.iface)) continue;
      if (!best || r.len > best.len || (r.len === best.len && r.ad < best.ad)) best = r;
    }
    return best;
  }
  /* who answers for this address on the segment behind an interface */
  function onLink(d, ifaceKey, ip, depth) {
    let seg = segment(d, ifaceKey);
    let hit = seg.att.find((x) => x.i.ip === ip);
    if (hit) return { dev: hit.d, iface: hit.i, seg };
    /* a route can name an interface the LLD gave an address to but the port mapping does not
       cable (the management /29 is written that way): look for the address on the device's
       other segments before calling it unreachable */
    for (const i of ifsOf(d).values()) {
      if (i.k === ifaceKey || !i.ip) continue;
      const s2 = segment(d, i.k);
      const h2 = s2.att.find((x) => x.i.ip === ip);
      if (h2) return { dev: h2.d, iface: h2.i, seg: s2 };
    }
    /* a host is not a router: it is answered by the switch it hangs off, so the test is that
       the switch is on this segment and the port still carries the VLAN */
    const host = eps.find((e) => e.ip === ip);
    if (host) {
      const names = new Set([own(d).name]);
      for (const s of seg.path) {
        names.add(s.d.name);
        names.add(s.to.name);
      }
      for (const c of host.conns) {
        if (c.port.st !== "Active" || !portUp(c.dev, c.port)) continue;
        const si = ifaceOf(own(c.dev), c.port.p);
        if (!names.has(own(c.dev).name)) continue;
        if (seg.vlan != null && si && si.mode === "access" && si.vlan !== seg.vlan) continue;
        return { host, seg, via: c };
      }
    }
    return { seg };
  }

  /* ---- the walk itself */
  const MAXHOPS = 40;
  let OPEN_FW = false;
  function trace(opts) {
    buildTables();
    const dst = String(opts.dst || "").trim();
    const ctx = opts._ctx || { hops: [], depth: 0, ttl: 64 };
    ctx.openFw = !!opts.openFw;
    if (!opts._ctx) OPEN_FW = ctx.openFw;
    const PH = opts.phase || "inner";
    if (!ipOk(dst)) return { ok: false, hops: [], why: "That is not an IPv4 address." };
    let cur;
    if (opts.from && opts.from.kind === "host") {
      const e = opts.from.ep;
      ctx.hops.push({ kind: "host", dev: null, name: e.name, ip: e.ip, phase: PH, note: "the packet starts here" });
      if (e.ip === dst) return { ok: true, hops: ctx.hops, why: "Source and destination are the same address." };
      const c = e.conns.find((c) => c.port.st === "Active" && portUp(c.dev, c.port));
      if (!c) return { ok: false, hops: ctx.hops, why: e.name + " has no live port in the port mapping." };
      const sw = own(c.dev),
        si = ifaceOf(sw, c.port.p);
      const vlan = e.vlan != null ? e.vlan : si && si.vlan;
      const dom = vlanDomain(sw, vlan, c.port.p);
      const gw = (e.rec && e.rec.gw) || null;
      const gwAtt = dom.att.find((x) => x.i.ip === gw) || dom.att.find((x) => x.i.ip);
      ctx.hops.push({
        kind: "l2",
        dev: sw,
        name: sw.name,
        phase: PH,
        inIf: c.port.p,
        note: e.name + " sends to its gateway" + (gw ? " " + gw : "") + ", so the frame enters VLAN " + vlan,
        l2: dom.path,
        vlan,
      });
      if (!gwAtt) return { ok: false, hops: ctx.hops, why: "Nothing in VLAN " + vlan + " at " + sw.site.title + " holds the gateway, so the packet has nowhere to go." };
      cur = { dev: gwAtt.d, iface: gwAtt.i, vrf: vrfKey(gwAtt.d, gwAtt.i), phase: PH };
      if (dst === gwAtt.i.ip && !lookup(gwAtt.d, cur.vrf, dst)) {
        ctx.hops.push(hopFor(gwAtt.d, gwAtt.i, null, null, dst, ctx, "This is the gateway's own address: the trace ends here."));
        return { ok: true, hops: ctx.hops, why: "" };
      }
    } else {
      const d = own(opts.from.dev);
      if (!d || !d.cfg) return { ok: false, hops: [], why: "That device has no configuration model." };
      cur = { dev: d, iface: null, vrf: opts.vrf || startVrf(d), phase: PH };
      if (d.ip === dst) return { ok: true, hops: [{ kind: "end", dev: d, name: d.name, phase: PH, note: "source and destination are this device" }], why: "" };
    }
    const seen = new Set();
    for (let n = 0; n < MAXHOPS; n++) {
      const d = cur.dev;
      if (!d || !d.cfg) break;
      const st = d.name + "|" + cur.vrf + "|" + dst;
      if (seen.has(st)) {
        ctx.hops.push({ kind: "drop", dev: d, name: d.name, phase: cur.phase, note: "routing loop: this device already saw the same packet" });
        return { ok: false, hops: ctx.hops, why: "The configuration sends the packet in a loop." };
      }
      seen.add(st);
      /* the destination is this device */
      if (cur.iface && cur.iface.ip === dst) {
        ctx.hops.push(hopFor(d, cur.iface, null, null, dst, cur, "the destination address is on this device: the packet is delivered"));
        return { ok: true, hops: ctx.hops, why: "" };
      }
      let route = lookup(d, cur.vrf, dst);
      if (!route && ctx.openFw && isFw(d)) route = assumeRoute(d, cur, dst);
      if (!route) {
        const alt = otherVrfWithRoute(d, cur.vrf, dst);
        ctx.hops.push({
          kind: "drop",
          dev: d,
          name: d.name,
          phase: cur.phase,
          inIf: cur.iface ? cur.iface.k : null,
          inVrf: cur.vrf,
          note:
            "no route to " + dst + " in " + vrfLabel(d, cur.vrf) + ": the packet is dropped here" +
            (alt ? ". This device does have a route to it in " + vrfLabel(d, alt) + " — start the trace from that table instead." : ""),
        });
        return {
          ok: false,
          hops: ctx.hops,
          why:
            d.name + " has no route to " + dst + " in " + vrfLabel(d, cur.vrf) + "." +
            (alt ? " It does in " + vrfLabel(d, alt) + "." : ""),
          altVrf: alt || null,
        };
      }
      if (route.code === "m") {
        const r = tunnel(d, cur, route, dst, ctx);
        if (!r.ok) return r;
        cur = r.cur;
        continue;
      }
      const via = route.via;
      let egressKey = route.iface,
        target = null,
        hop;
      if (route.code === "C") {
        /* the address is on this device itself: the packet has arrived */
        const mine = [...ifsOf(d).values()].find((i) => i.ip === dst && !i.shut);
        if (mine) {
          ctx.hops.push(hopFor(d, cur.iface, route, mine.k, dst, cur, "this is the device's own address: the packet is delivered"));
          return { ok: true, hops: ctx.hops, why: "" };
        }
        const t = onLink(d, route.iface, dst, ctx.depth);
        if (t.dev) target = { dev: t.dev, iface: t.iface };
        else if (t.host) {
          hop = hopFor(d, cur.iface, route, route.iface, dst, cur, "connected: the packet leaves here towards the host");
          hop.l2 = t.seg.path;
          hop.endHost = t.host;
          ctx.hops.push(hop);
          /* the host is not a router: its switch is the last device on the path, and the host
             itself is the last row, so the chain ends firewall -> switch -> host */
          const farSw = t.via ? own(t.via.dev) : null;
          if (farSw && farSw !== d) {
            ctx.hops.push({
              kind: "l2",
              dev: farSw,
              name: farSw.name,
              phase: cur.phase,
              inIf: t.via.port.p,
              vlan: t.seg.vlan,
              note: "the frame crosses this switch and goes out the port the host sits on",
            });
          }
          ctx.hops.push({
            kind: "host",
            dev: null,
            name: t.host.name,
            ip: t.host.ip,
            phase: cur.phase,
            endHost: t.host,
            keep: true,
            note: "the destination host: the packet arrives here",
          });
          return { ok: true, hops: ctx.hops, why: "" };
        } else {
          ctx.hops.push(
            hopFor(d, cur.iface, route, route.iface, dst, cur,
              "connected, but nothing in the design answers for " + dst + " on that segment")
          );
          return { ok: false, hops: ctx.hops, why: "Nothing on the segment behind " + route.iface + " answers for " + dst + "." };
        }
      } else if (route.code === "A") {
        /* an assumed route already names the interface it leaves by */
        egressKey = route.iface;
        const t = onLink(d, egressKey, via, ctx.depth);
        if (!t.dev) {
          ctx.hops.push(hopFor(d, cur.iface, route, egressKey, dst, cur, "assumed route, but no device answers for " + via + " on that segment"));
          return { ok: false, hops: ctx.hops, why: "The assumed route at " + d.name + " has no neighbour answering for " + via + "." };
        }
        target = { dev: t.dev, iface: t.iface };
        hop = hopFor(d, cur.iface, route, egressKey, dst, cur, "");
        hop.l2 = t.seg.path;
      } else {
        /* a next hop: it has to be reachable on a connected segment of the same VRF */
        const c = lookup(d, cur.vrf, via);
        if (!c) {
          ctx.hops.push(hopFor(d, cur.iface, route, null, dst, cur, "the next hop " + via + " is not reachable from any interface in this VRF"));
          return { ok: false, hops: ctx.hops, why: "The next hop " + via + " is not on any connected segment of " + d.name + " in " + vrfLabel(d, cur.vrf) + "." };
        }
        if (c.code === "m") {
          const r = tunnel(d, cur, c, via, ctx);
          if (!r.ok) return r;
          cur = r.cur;
          continue;
        }
        egressKey = c.code === "C" ? c.iface : c.iface;
        const t = onLink(d, egressKey, via, ctx.depth);
        if (!t.dev) {
          ctx.hops.push(hopFor(d, cur.iface, route, egressKey, dst, cur, "the next hop " + via + " is on that segment but no device holds it"));
          return { ok: false, hops: ctx.hops, why: "No device holds the next hop " + via + " on the segment behind " + egressKey + "." };
        }
        target = { dev: t.dev, iface: t.iface };
        hop = hopFor(d, cur.iface, route, egressKey, dst, cur, "");
        hop.l2 = t.seg.path;
      }
      if (!hop) hop = hopFor(d, cur.iface, route, egressKey, dst, cur, "");
      ctx.hops.push(hop);
      if (!target) return { ok: false, hops: ctx.hops, why: "The path stops at " + d.name + "." };
      if (--ctx.ttl <= 0) {
        ctx.hops.push({ kind: "drop", dev: target.dev, name: target.dev.name, phase: cur.phase, note: "TTL reached 0" });
        return { ok: false, hops: ctx.hops, why: "TTL expired." };
      }
      cur = { dev: target.dev, iface: target.iface, vrf: vrfKey(target.dev, target.iface), phase: cur.phase };
    }
    return { ok: false, hops: ctx.hops, why: "The walk did not finish within " + MAXHOPS + " devices." };
  }

  /* "firewall open": when the firewall has no route, find the exit that would carry the packet
     if one existed. First another virtual domain on the same box that already has a route;
     then an interface whose neighbour on the far side of the cable does have one. The hop is
     marked assumed either way, so it can never be mistaken for a configured route. */
  function assumeRoute(d, cur, dst) {
    const t = tables.get(d.name);
    if (t)
      for (const k of t.keys()) {
        if (k === cur.vrf) continue;
        const r = lookup(d, k, dst);
        if (r && r.iface && onLink(d, r.iface, r.via, 0).dev)
          return {
            net: r.net,
            len: r.len,
            code: "A",
            src: "assumed",
            iface: r.iface,
            via: r.via,
            ad: 999,
            assumed: "route",
            assumedWhy: "no route to " + dst + " in VDOM " + cur.vrf + "; VDOM " + k + " has one, so the packet is assumed to be routed between them",
            viaVdom: k,
          };
      }
    for (const i of ifsOf(d).values()) {
      if (!i.ip || i.shut) continue;
      const seg = segment(d, i.k);
      for (const a of seg.att) {
        if (a.d === d) continue;
        const r2 = lookup(a.d, vrfKey(a.d, a.i), dst);
        if (!r2) continue;
        return {
          net: "0.0.0.0",
          len: 0,
          code: "A",
          src: "assumed",
          iface: i.k,
          via: a.i.ip,
          ad: 999,
          assumed: "route",
          assumedWhy:
            "no route to " + dst + " in VDOM " + cur.vrf + "; assumed a default route out of this firewall towards " + a.d.name + ", which does have one",
        };
      }
    }
    return null;
  }
  /* another table on the same device that would have carried this address: the usual reason a
     trace from a router stops is that it started in the transport table instead of the service one */
  function otherVrfWithRoute(d, vrf, dst) {
    const t = tables.get(d.name);
    if (!t) return null;
    for (const k of t.keys()) {
      if (k === vrf) continue;
      const r = lookup(d, k, dst);
      if (r) return k;
    }
    return null;
  }
  function startVrf(d) {
    const ks = new Set([...ifsOf(d).values()].filter((i) => i.ip).map((i) => vrfKey(d, i)));
    if (ks.has("1")) return "1";
    if (ks.has("500")) return "500";
    return "0";
  }

  /* one device's decision, with everything the panel needs to explain it */
  function hopFor(d, inI, route, outKey, dst, cur, note) {
    const out = outKey ? ifsOf(d).get(outKey) : null;
    const h = {
      kind: "l3",
      dev: d,
      name: d.name,
      phase: cur.phase,
      inIf: inI ? inI.k : null,
      inIp: inI ? inI.ip : null,
      inVrf: cur.vrf,
      inVdom: isFw(d) ? cur.vrf : null,
      route,
      outIf: outKey,
      outIp: out ? out.ip : null,
      outVdom: isFw(d) && out ? vrfKey(d, out) : null,
      nextHop: route && route.via ? route.via : dst,
      note,
    };
    if (isFw(d) && h.inVdom && h.outVdom && h.inVdom !== h.outVdom)
      h.policy = h.inVdom + " → " + h.outVdom;
    if (isFw(d) && d.twin) h.ha = { peer: d.twin.name, role: d.primary ? "active" : "standby" };
    if (route && route.assumed) h.assumed = { kind: route.assumed, why: route.assumedWhy };
    else if (h.policy && OPEN_FW)
      h.assumed = { kind: "policy", why: "the " + h.policy + " policy is assumed to permit this traffic" };
    return h;
  }

  /* the overlay: encapsulate, walk the underlay, decapsulate, carry on inside */
  function tunnel(d, cur, route, dst, ctx) {
    const h = hopFor(d, cur.iface, route, null, dst, cur, "");
    h.kind = "tunnel";
    h.tloc = route.tloc;
    h.note = "VRF " + cur.vrf + " route learned over OMP: encapsulate into the IPsec tunnel to " + (route.tloc || "the far edge");
    ctx.hops.push(h);
    if (ctx.depth > 3) return { ok: false, hops: ctx.hops, why: "Tunnel recursion too deep." };
    /* the tunnel needs a transport uplink. If every default route in VPN 0 sits on a shut
       interface there is no tunnel at all, and that is a real break, not missing data. */
    const t0 = tables.get(d.name);
    const upDefault = (r) => {
      if (r.iface) return ifUp(d, r.iface);
      const c = lookup(d, "0", r.via);
      return !!(c && c.iface && ifUp(d, c.iface));
    };
    const defaults = ((t0 && t0.get("0")) || []).filter((r) => r.len === 0 && upDefault(r));
    if (!defaults.length) {
      ctx.hops.push({
        kind: "drop",
        dev: d,
        name: d.name,
        phase: cur.phase,
        inIf: cur.iface ? cur.iface.k : null,
        inVrf: cur.vrf,
        note: "the overlay route needs a tunnel, and no transport uplink in VPN 0 is up: the packet is dropped here",
      });
      return { ok: false, hops: ctx.hops, why: d.name + " has no working transport uplink, so the tunnel cannot be built." };
    }
    const cands = (route.tlocs && route.tlocs.length ? route.tlocs : [route.tloc]).filter(Boolean);
    let t = { ok: false, why: "" };
    for (const tc of cands) {
      const save = ctx.hops.length;
      h.tloc = tc;
      t = traceUnderlay(d, { tloc: tc }, ctx);
      if (t.ok) {
        if (cands.indexOf(tc) > 0)
          ctx.hops.push({
            kind: "gap",
            dev: null,
            name: "failover",
            phase: "outer",
            note: "the mpls transport did not carry it, so the tunnel is built over private1 to " + tc + " instead: this is the path BFD would move the flow to.",
          });
        break;
      }
      ctx.hops.length = save;
    }
    if (!t.ok) {
      /* if the edge itself cannot send the tunnel packet, the configuration is the reason and
         the trace stops here. If a device further in has no route, the workbook is missing
         that hop, and the panel says so instead of pretending the tunnel is a straight line. */
      const firstDrop = ctx.hops.filter((x) => x.kind === "drop").pop();
      if (firstDrop && firstDrop.dev === d) return t;
      ctx.hops.push({
        kind: "gap",
        dev: null,
        name: "underlay",
        phase: "outer",
        note: t.why + " The tunnel is shown from the far edge on, which is where the configuration picks the packet up again.",
      });
      const peer = Object.values(devs).find((x) => x.name === route.peer && x.cfg);
      if (!peer) return { ok: false, hops: ctx.hops, why: t.why };
      return { ok: true, cur: { dev: own(peer), iface: null, vrf: cur.vrf, phase: cur.phase } };
    }
    const last = t.last;
    const dec = {
      kind: "decap",
      dev: last,
      name: last.name,
      phase: cur.phase,
      inVrf: "0",
      note: "the tunnel ends here: decapsulate and look the packet up again in " + vrfLabel(last, cur.vrf),
    };
    ctx.hops.push(dec);
    return { ok: true, cur: { dev: last, iface: null, vrf: cur.vrf, phase: cur.phase } };
  }
  function traceUnderlay(from, route, ctx) {
    const dest = route.tloc;
    if (!dest) return { ok: false, hops: ctx.hops, why: "The OMP route has no transport address to build a tunnel to." };
    ctx.depth++;
    const saved = ctx.hops.length;
    const r = trace({ from: { kind: "dev", dev: from }, dst: dest, vrf: "0", phase: "outer", _ctx: ctx });
    ctx.depth--;
    if (!r.ok) {
      /* the underlay's own hops did not resolve: drop them so the panel shows one honest gap
         instead of a partial walk that looks like a path */
      ctx.hops.length = saved;
      return { ok: false, hops: ctx.hops, why: "The underlay cannot carry the tunnel to " + dest + " from the configuration in the workbook: " + r.why };
    }
    const last = r.hops.filter((h) => h.dev && h.kind !== "drop").pop();
    return { ok: true, last: last ? last.dev : null, hops: ctx.hops };
  }

  /* ---- the panel: pick the two ends, then walk it device by device */
  /* the picker: open the tracer and the whole chart is there to choose two ends from */
  const T = { src: null, dstEp: null, dst: "", vrf: "", step: -1, playing: false, res: null, picking: false, follow: false, openFw: false };
  const ptG = new THREE.Group();
  scene.add(ptG);
  /* the packet itself: an envelope, the way a packet tracer draws one, on a sprite so it
     always faces the camera and stays readable at any zoom */
  function envelopeTexture(ink) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    const r = (x, y, w, h, k) => {
      g.beginPath();
      g.moveTo(x + k, y);
      g.lineTo(x + w - k, y);
      g.quadraticCurveTo(x + w, y, x + w, y + k);
      g.lineTo(x + w, y + h - k);
      g.quadraticCurveTo(x + w, y + h, x + w - k, y + h);
      g.lineTo(x + k, y + h);
      g.quadraticCurveTo(x, y + h, x, y + h - k);
      g.lineTo(x, y + k);
      g.quadraticCurveTo(x, y, x + k, y);
      g.closePath();
    };
    g.shadowColor = "rgba(0,0,0,0.35)";
    g.shadowBlur = 8;
    g.fillStyle = ink === "drop" ? "#ffe9e7" : "#ffffff";
    r(12, 26, 104, 76, 10);
    g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = ink === "drop" ? "#c0392b" : "#0f7c8a";
    g.lineWidth = 6;
    g.stroke();
    g.beginPath();
    g.moveTo(16, 32);
    g.lineTo(64, 74);
    g.lineTo(112, 32);
    g.strokeStyle = ink === "drop" ? "#c0392b" : "#0f7c8a";
    g.lineWidth = 5;
    g.stroke();
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 4;
    return t;
  }
  const TEX_OK = envelopeTexture("ok"),
    TEX_DROP = envelopeTexture("drop");
  const ptPkt = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: TEX_OK, transparent: true, depthTest: false, depthWrite: false })
  );
  ptPkt.scale.set(2.7, 2.7, 1);
  ptPkt.renderOrder = 10;
  ptPkt.visible = false;
  scene.add(ptPkt);
  const ptHalo = new THREE.Mesh(
    new THREE.SphereGeometry(1.15, 18, 12),
    new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.32, blending: ADD, depthWrite: false })
  );
  ptHalo.visible = false;
  scene.add(ptHalo);
  let ptRun = null;

  /* ---- only the cables the packet uses stay on the chart while a trace is running */
  let ptHidden = null;
  function ptRestoreLinks() {
    if (!ptHidden) return;
    for (const [L, v] of ptHidden) if (L.obj) L.obj.visible = v;
    ptHidden = null;
  }
  /* a firewall pair's own inter-VLAN is part of what the pair needs, so it is never swept up
     with the unused cables: it stays on the chart whether or not this packet crosses it */
  function isHALink(L) {
    const s = [L.role, L.label, L.note].filter(Boolean).join(" ");
    return /(^|[^a-z])(ha|ha-link|heartbeat|hasync|sync)([^a-z]|$)/i.test(s);
  }
  function ptFilterLinks(used) {
    ptRestoreLinks();
    ptHidden = new Map();
    for (const L of links) {
      if (used.has(L) || isHALink(L) || !L.obj) continue;
      ptHidden.set(L, L.obj.visible);
      L.obj.visible = false;
    }
  }
  let ptMarks = [];
  function ptClearMarks() {
    for (const L of ptMarks) {
      if (L && L.el && L.el.parentNode) L.el.parentNode.removeChild(L.el);
      const i = typeof labelList !== "undefined" ? labelList.indexOf(L) : -1;
      if (i >= 0) labelList.splice(i, 1);
    }
    ptMarks = [];
  }

  /* the sites the packet never touches leave the chart too, platform and all */
  let ptSitesHidden = null,
    ptLabelsHidden = null;
  function siteGroupOf(s) {
    const pm = (typeof pick !== "undefined" ? pick : []).find((o) => o && o.userData && o.userData.obj === s);
    return pm ? pm.parent : null;
  }
  function ptRestoreSites() {
    if (ptSitesHidden) {
      for (const [g, v] of ptSitesHidden) if (g) g.visible = v;
      ptSitesHidden = null;
    }
    if (ptLabelsHidden) {
      for (const [L, v] of ptLabelsHidden) if (L) L.show = v;
      ptLabelsHidden = null;
    }
  }
  function ptFilterSites(used) {
    ptRestoreSites();
    ptSitesHidden = new Map();
    ptLabelsHidden = new Map();
    for (const k in sites) {
      if (used.has(k)) continue;
      const s = sites[k],
        g = siteGroupOf(s);
      if (g) {
        ptSitesHidden.set(g, g.visible);
        g.visible = false;
      }
      /* labels are shown by their own flag, not by their style: the render loop rewrites the
         style every frame, so switching the flag off is what actually hides them */
      const hide = (L) => {
        if (!L || !L.el || ptLabelsHidden.has(L)) return;
        ptLabelsHidden.set(L, L.show);
        L.show = false;
      };
      hide(s.label);
      (s.devices || []).forEach((d) => hide(d.label));
    }
  }
  /* every other view clears the highlight when it takes over: put the chart back then */
  const _clearHL0 = clearHL;
  clearHL = function () {
    _clearHL0();
    ptRestoreLinks();
    ptRestoreSites();
    ptClearMarks();
  };

  const devList = () =>
    Object.values(devs)
      .filter((d) => !d.hidden && !d.synth && !d.ghost && d.cfg)
      .sort((a, b) => a.name.localeCompare(b.name));

  const epOf = (o) => (o && o.conns ? { kind: "host", ep: o } : o && o.cfg ? { kind: "dev", dev: own(o) } : null);
  const epName = (e) => (e ? (e.kind === "host" ? e.ep.name : e.dev.name) : "");
  const epIp = (e) => (e ? (e.kind === "host" ? e.ep.ip : e.dev.ip) || "" : "");

  function openTracer() {
    stopFlow();
    clearFail();
    if (mode === "failure") setMode("physical");
    openPanel();
    clearHL();
    setDim(false);
    ptRestoreLinks();
    ptRestoreSites();
    T.res = null;
    T.step = -1;
    T.picking = true;
    T.src = null;
    T.dstEp = null;
    T.dst = "";
    T.vrf = "";
    head("Packet tracer", "Pick two ends on the chart", "", C.canal,
      "Click the source device or host, then the destination. The whole topology is here to pick from; the rest of it leaves the chart once the packet has a path.");
    renderPicker();
  }

  function pickRow(label, e, hint) {
    if (!e)
      return `<div class="ptpick ptempty"><span>${esc(hint)}</span></div>`;
    const d = e.kind === "dev" ? e.dev : null;
    const site = d ? d.site.title : e.ep.site ? e.ep.site.title : "";
    return `<div class="ptpick"><b>${esc(epName(e))}</b><span>${esc(epIp(e))}${site ? " · " + esc(site) : ""}</span>${
      d ? `<button type="button" class="ptx" data-unpick="1" aria-label="Choose another">×</button>` : ""
    }</div>`;
  }

  /* the switch that opens the firewall for this trace, and says so wherever it matters */
  function openFwChip() {
    return `<button type="button" class="chip ptfw" id="ptFw" aria-pressed="${T.openFw ? "true" : "false"}">Firewall open${T.openFw ? " · on" : ""}</button>`;
  }
  function wireOpenFw() {
    const b = $("#ptFw");
    if (!b || b.dataset.wired === "1") return;
    b.dataset.wired = "1";
    b.addEventListener("click", () => {
      T.openFw = !T.openFw;
      b.setAttribute("aria-pressed", T.openFw ? "true" : "false");
      b.textContent = "Firewall open" + (T.openFw ? " · on" : "");
      if (T.res) runTracer();
      else renderPicker();
    });
  }

  function renderPicker() {
    const src = T.src,
      dstE = T.dstEp;
    const d = src && src.kind === "dev" ? src.dev : null;
    let vrfHtml = "";
    if (d) {
      const ks = [...new Set([...ifsOf(d).values()].filter((i) => i.ip).map((i) => vrfKey(d, i)))].sort();
      if (!ks.length) ks.push("0");
      const want = T.vrf || startVrf(d);
      vrfHtml = `<div class="pick" style="margin-top:8px"><label for="ptVrf">From</label><select id="ptVrf">${ks
        .map((k) => `<option value="${esc(k)}"${k === want ? " selected" : ""}>${esc(vrfLabel(d, k))}</option>`)
        .join("")}</select></div>
        <p class="ptnote">${esc(vrfHint(d, want))}</p>`;
    }
    pbody.innerHTML = `
      <div class="sec"><h4>1 · Source</h4>${pickRow("Source", src, "click a device or a host on the chart")}${vrfHtml}</div>
      <div class="sec"><h4>2 · Destination</h4>${pickRow("Destination", dstE, "click the second device or host on the chart")}
        <div class="pick" style="margin-top:8px"><label for="ptAddr">Address</label><input id="ptAddr" type="text" inputmode="decimal" spellcheck="false" value="${esc(T.dst)}" placeholder="the address to trace to" /></div>
        <div class="filters" style="margin-top:9px"><button type="button" class="go" id="ptRun"${src && (dstE || T.dst) ? "" : " disabled"}>${T.res ? "Run again" : "Run"}</button><button type="button" class="chip" id="ptReset">Start again</button>${openFwChip()}</div>
        <p class="ptnote">${T.openFw ? "Firewall open: a FortiGate is assumed to permit and to route where the configuration has nothing. Every hop that only exists because of that is marked assumed." : "With the firewall open, a FortiGate no longer stops the packet: policies are assumed to permit and a missing route at the firewall is assumed to exist. Assumed hops are marked."}</p>
        <p class="lead" id="ptMsg">${src && dstE ? "Both ends chosen. Run it, or type another address first." : "The address is filled from the destination you pick; change it if you want a different host."}</p>
      </div>
      <div id="ptOut"></div>`;
    if ($("#ptVrf"))
      $("#ptVrf").addEventListener("change", () => {
        T.vrf = $("#ptVrf").value;
        const n = $(".ptnote");
        if (n) n.textContent = vrfHint(d, T.vrf);
      });
    $("#ptAddr").addEventListener("input", () => {
      T.dst = $("#ptAddr").value.trim();
      const b = $("#ptRun");
      if (b) b.disabled = !(T.src && (T.dstEp || T.dst));
    });
    $("#ptAddr").addEventListener("keydown", (e) => {
      if (e.key === "Enter") runTracer();
    });
    $("#ptRun").addEventListener("click", runTracer);
    $("#ptReset").addEventListener("click", openTracer);
    wireOpenFw();
    pbody.querySelectorAll("[data-unpick]").forEach((b) =>
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const sec = b.closest(".sec");
        if (sec && sec.querySelector("h4").textContent.startsWith("1")) T.src = null;
        else T.dstEp = null;
        T.res = null;
        T.picking = true;
        ptRestoreLinks();
        ptRestoreSites();
        clearHL();
        setDim(false);
        renderPicker();
      })
    );
  }

  /* what each table on this device is for, so the VRF choice is never a mystery */
  function vrfHint(d, k) {
    if (isFw(d)) return "VDOM " + k + " on this firewall: each virtual domain keeps its own table.";
    if (k === "1") return "VPN 1 is where users and servers are: the site subnets, learned over OMP.";
    if (k === "0") return "VPN 0 carries the tunnels. It holds the transport addresses only, so a user address usually has no route here.";
    if (k === "500") return "VPN 500 is device management.";
    return "VRF " + k + " on this device.";
  }

  /* a click on the chart chooses an end while the tracer is picking */
  const _select0 = select;
  select = function (o) {
    if (T.picking) {
      const e = epOf(o);
      if (e) {
        if (!T.src) {
          T.src = e;
          if (!T.vrf && e.kind === "dev") T.vrf = startVrf(e.dev);
          if (!T.dst) T.dst = "";
        } else if (!T.dstEp) {
          T.dstEp = e;
          T.dst = epIp(e);
        } else {
          T.dstEp = e;
          T.dst = epIp(e);
        }
        renderPicker();
        const again = $("#ptAddr");
        if (again && T.src && T.dstEp) again.focus();
        return;
      }
    }
    _select0(o);
  };

  function runTracer() {
    const src = T.src;
    const dst = ($("#ptAddr") ? $("#ptAddr").value : T.dst).trim();
    if (!src || !dst) return;
    T.dst = dst;
    T.vrf = $("#ptVrf") ? $("#ptVrf").value : T.vrf;
    T.picking = false;
    head("Packet tracer", "The path the configuration gives it", dst, C.canal,
      "Step it device by device. Only what this packet touches is left on the chart.");
    const r = trace({ from: src, dst, vrf: T.vrf || undefined, openFw: T.openFw });
    /* a trace that starts in the wrong table of the source device is the commonest stop: if
       another table there would have carried it, offer that one instead of leaving him to guess */
    if (!r.ok && !r.altVrf && src.kind === "dev") {
      const alt = otherVrfWithRoute(src.dev, T.vrf || "0", dst);
      if (alt) {
        r.altVrf = alt;
        r.why += " It does in " + vrfLabel(src.dev, alt) + ".";
      }
    }
    T.res = r;
    T.step = r.hops.length ? 0 : -1;
    T.follow = false;
    renderTrace();
    paintPath();
    goto(0);
  }

  const CODE_TXT = { C: "connected", S: "static", O: "OSPF", m: "OMP" };
  const codeColor = (c) => (c === "C" ? "#2f6f4f" : c === "S" ? "#7a4fc0" : c === "O" ? "#0f7c8a" : "#c07a00");
  function hopRow(h, i) {
    if (h.kind === "host")
      return `<div class="step" id="ptS${i}" data-step="${i}"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">${esc(h.name)}</b><span class="inst">host</span></div>
        <div class="io">${esc(h.ip || "")}</div><div class="rm">${esc(h.note || "")}</div></div>`;
    if (h.kind === "l2")
      return `<div class="step" id="ptS${i}" data-step="${i}"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">${esc(h.name)}</b><span class="inst">VLAN ${esc(h.vlan)}</span></div>
        <div class="io">${esc(h.inIf || "")} · layer 2</div><div class="rm">${esc(h.note || "")}</div></div>`;
    if (h.kind === "gap")
      return `<div class="step" id="ptS${i}" data-step="${i}" style="border-color:#c98a00"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">underlay</b><span class="inst" style="--vc:#c98a00">not in the workbook</span></div>
        <div class="io">${esc(h.note || "")}</div></div>`;
    if (h.kind === "drop")
      return `<div class="step" id="ptS${i}" data-step="${i}" style="border-color:#c0392b"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">${esc(h.name)}</b><span class="inst" style="--vc:#c0392b">dropped</span></div>
        <div class="io">${esc(h.inIf || "")}${h.inVrf ? " · " + esc(vrfLabel(h.dev, h.inVrf)) : ""}</div><div class="rm">${esc(h.note || "")}</div></div>`;
    const r = h.route,
      rt = r ? `<span class="inst" style="--vc:${codeColor(r.code)}">${r.code} ${esc(r.net)}/${r.len}</span>` : "";
    const ph = h.phase === "outer" ? `<span class="inst" style="--vc:#8a6d3b">underlay</span>` : "";
    const asm = h.assumed ? `<span class="inst" style="--vc:#c98a00">assumed ${esc(h.assumed.kind)}</span>` : "";
    const haT = h.ha ? `<span class="inst" style="--vc:#6b7f9b">HA: ${esc(h.ha.peer)} standby</span>` : "";
    return `<div class="step" id="ptS${i}" data-step="${i}"><span class="n">${i + 1}</span>
      <div class="top"><button class="dst" type="button" data-dev="${esc(h.name)}">${esc(h.name)}</button>
      <span class="inst">${esc(vrfLabel(h.dev, h.inVrf))}</span>${rt}${ph}${asm}${haT}</div>
      <div class="io">${esc(h.inIf || "—")}${h.inIp ? " " + esc(h.inIp) : ""} → ${esc(h.outIf || "—")}${h.outIp ? " " + esc(h.outIp) : ""}</div>
      <div class="rm">${esc(h.kind === "tunnel" ? "encapsulate · " + (h.tloc || "") : h.kind === "decap" ? "decapsulate" : r && r.via ? "next hop " + r.via : h.note || "")}</div></div>`;
  }
  function mask(l) {
    return maskOf(l);
  }
  function cfgLines(h) {
    const L = [];
    const d = h.dev;
    if (!d) return L;
    const fw = isFw(d);
    const blk = (i) => {
      if (!i) return;
      if (fw) {
        L.push('config system interface', '  edit "' + i.k + '"');
        if (i.vdom) L.push('    set vdom "' + i.vdom + '"');
        if (i.ip) L.push("    set ip " + i.ip + " " + mask(i.len));
        L.push("  next", "end");
        return;
      }
      L.push("interface " + longName(i.k));
      if (isSw(d)) {
        if (i.mode === "trunk") {
          L.push(" switchport mode trunk");
          L.push(" switchport trunk allowed vlan " + (i.allowed === "all" ? "all" : [...(i.allowed || [])].sort((a, b) => a - b).join(",")));
        } else if (i.mode === "access") L.push(" switchport mode access", " switchport access vlan " + i.vlan);
        else if (i.mode === "routed") L.push(" no switchport");
      }
      if (i.vrf) L.push(" vrf forwarding " + i.vrf);
      if (i.ip) L.push(" ip address " + i.ip + " " + mask(i.len));
      if (i.shut) L.push(" shutdown");
    };
    if (h.inIf && h.dev) blk(ifsOf(d).get(h.inIf));
    const r = h.route;
    if (r) {
      if (r.code === "C") L.push("! " + r.net + "/" + r.len + " is connected on " + longName(r.iface || h.outIf || ""));
      else if (r.code === "S")
        L.push(fw ? "config router static · dst " + r.net + "/" + r.len + " gateway " + r.via : "ip route " + (h.inVrf && h.inVrf !== "0" ? "vrf " + h.inVrf + " " : "") + r.net + " " + mask(r.len) + " " + r.via);
      else if (r.code === "O") L.push("! " + r.net + "/" + r.len + " learned over " + r.src);
      else if (r.code === "m") L.push("! " + r.net + "/" + r.len + " learned over OMP from " + (r.peer || "another edge") + ", tunnel to " + (r.tloc || ""));
    }
    if (h.outIf && h.outIf !== h.inIf) blk(ifsOf(d).get(h.outIf));
    return L;
  }
  function provTag(src) {
    if (!src) return "";
    const map = { config: ["config", "#2f6f4f"], lld: ["from the LLD", "#8a6d3b"], p2p: ["from the /31", "#7a4fc0"], iplist: ["IP list gateway", "#1c8fb8"] };
    const m = map[src] || [src, "#7f9bbd"];
    return `<span class="inst" style="--vc:${m[1]}">${esc(m[0])}</span>`;
  }
  function renderDetail(i) {
    const box = $("#ptDetail");
    if (!box) return;
    const h = T.res.hops[i];
    if (!h) {
      box.innerHTML = "";
      return;
    }
    const d = h.dev;
    let html = `<div class="sec"><h4>Step ${i + 1} of ${T.res.hops.length}${d ? " · " + esc(d.name) : ""}</h4>`;
    if (h.kind === "host") html += `<p class="lead">${esc(h.name)} · ${esc(h.ip || "")}. ${esc(h.note || "")}</p>`;
    else if (h.kind === "l2")
      html += `<p class="lead">${esc(h.note || "")}. The frame crosses ${h.l2 ? h.l2.length : 0} cable(s) inside VLAN ${esc(h.vlan)} and leaves the switch towards the router that holds the gateway.</p>`;
    else if (h.kind === "drop") html += `<p class="lead"><b>Dropped here.</b> ${esc(h.note || "")}</p>`;
    else if (h.kind === "decap" || h.kind === "gap") html += `<p class="lead">${esc(h.note || "")}</p>`;
    else {
      const r = h.route,
        inI = h.inIf ? ifsOf(d).get(h.inIf) : null,
        outI = h.outIf ? ifsOf(d).get(h.outIf) : null;
      html += `<table class="nw">
        <tr><td>In</td><td>${esc(h.inIf || "—")}${h.inIp ? " · " + esc(h.inIp) : ""} ${provTag(inI && inI.src)}</td></tr>
        <tr><td>${isFw(d) ? "VDOM" : "VRF"}</td><td>${esc(vrfLabel(d, h.inVrf))}</td></tr>`;
      if (r)
        html += `<tr><td>Lookup</td><td><b>${esc(r.code === "A" ? "assumed route" : CODE_TXT[r.code] || r.code)}</b> ${esc(r.net)}/${r.len}${r.via ? " via " + esc(r.via) : ""} ${provTag(r.src)}</td></tr>
                 <tr><td>Match</td><td>${esc(r.len === 0 ? "default route" : "longest prefix for " + T.dst)}${r.code === "C" ? ", directly connected" : ""}</td></tr>`;
      if (h.outIf) html += `<tr><td>Out</td><td>${esc(h.outIf)}${h.outIp ? " · " + esc(h.outIp) : ""} ${provTag(outI && outI.src)}</td></tr>`;
      if (h.nextHop) html += `<tr><td>Next hop</td><td>${esc(h.nextHop)}</td></tr>`;
      if (h.kind === "tunnel") html += `<tr><td>Tunnel</td><td>IPsec to ${esc(h.tloc || "")} — the underlay below carries it</td></tr>`;
      if (h.policy) html += `<tr><td>Policy</td><td>${esc(h.policy)} — ${h.assumed && h.assumed.kind === "policy" ? "<b>assumed to permit</b> (firewall open)" : "an inter-VDOM policy must permit it (the policy table is not in the reconstructed config)"}</td></tr>`;
      if (h.ha)
        html += `<tr><td>HA pair</td><td>${esc(h.name)} and ${esc(h.ha.peer)} are one HA cluster sharing one configuration. The packet goes through <b>${esc(h.name)}</b>; ${esc(h.ha.peer)} is the standby member and carries nothing.</td></tr>
                 <tr><td>HA link</td><td>${
                   T.haLinks && T.haLinks.length
                     ? T.haCrossed && T.haCrossed.length
                       ? "the inter-VLAN between the two firewalls is the HA link on the chart, and this packet crosses it"
                       : "the inter-VLAN between the two firewalls is the HA link on the chart. The packet does not cross it: that VLAN carries firewall-to-firewall state sync, not the data path"
                     : "the workbook has no inter-VLAN between the two firewalls: no cable between them, no port on either unit, no VLAN tag. Nothing is drawn, and the packet crosses nothing, because there is no HA link in the data"
                 }.</td></tr>`;
      if (h.assumed) html += `<tr><td>Assumed</td><td><b>${esc(h.assumed.kind)}</b> — ${esc(h.assumed.why)}. This hop exists only because the firewall is open.</td></tr>`;
      html += `</table>`;
      if (h.note) html += `<p class="lead" style="margin-top:6px">${esc(h.note)}</p>`;
      const lines = cfgLines(h);
      if (lines.length) html += `<div class="ptcfg"><h5>The configuration that decided it</h5><pre>${esc(lines.join("\n"))}</pre></div>`;
    }
    html += `</div>`;
    box.innerHTML = html;
  }
  function renderTrace() {
    const out = $("#ptOut");
    if (!out) return;
    const r = T.res;
    if (!r) {
      out.innerHTML = "";
      return;
    }
    const n = r.hops.length;
    out.innerHTML = `<div class="sec"><h4>${r.ok ? "Delivered" : "It stops short"}</h4>
      <p class="lead" id="ptVerdict">${r.ok ? "<b>" + esc(T.dst) + "</b> is reachable in " + n + " steps from the configuration as it stands now." : "<b>Dropped.</b> " + esc(r.why)}</p>
      ${r.altVrf ? `<div class="filters" style="margin-top:6px"><button type="button" class="chip" id="ptAlt">Trace it from ${esc(vrfLabel(T.src && T.src.kind === "dev" ? T.src.dev : null, r.altVrf))}</button></div>` : ""}
      <p class="ptnote">Only the cables this packet uses are on the chart. The envelope moves along them as you step.</p>
      <div class="rows" id="ptRows">${r.hops.map(hopRow).join("")}</div>
      <div class="filters" style="margin-top:9px"><button type="button" class="chip" id="ptPrev">← Back</button><button type="button" class="go" id="ptNext">Next →</button><button type="button" class="chip" id="ptPlay">Play</button><button type="button" class="chip" id="ptAgain">Change the ends</button></div>
      <div id="ptDetail"></div>
      <p class="ptend" id="ptEnd"></p></div>`;
    $("#ptNext").addEventListener("click", () => goto(T.step + 1));
    $("#ptPrev").addEventListener("click", () => goto(T.step - 1));
    $("#ptPlay").addEventListener("click", play);
    $("#ptAgain").addEventListener("click", openTracer);
    wireOpenFw();
    if ($("#ptAlt"))
      $("#ptAlt").addEventListener("click", () => {
        T.vrf = T.res.altVrf;
        const sel = $("#ptVrf");
        if (sel && [...sel.options].some((o) => o.value === T.vrf)) sel.value = T.vrf;
        runTracer();
      });
    $("#ptRows").addEventListener("click", (e) => {
      const row = e.target.closest("[data-step]");
      if (row) goto(+row.dataset.step);
      const dv = e.target.closest("[data-dev]");
      if (dv) {
        const d = devs[dv.dataset.dev];
        if (d) select(d);
      }
    });
    renderDetail(T.step);
  }
  function goto(i) {
    if (!T.res || !T.res.hops.length) return;
    T.follow = true;
    T.step = Math.max(0, Math.min(T.res.hops.length - 1, i));
    pbody.querySelectorAll("#ptRows .step.sel").forEach((x) => x.classList.remove("sel"));
    const el = $("#ptS" + T.step);
    if (el) {
      el.classList.add("sel");
      el.scrollIntoView({ block: "nearest", behavior: REDUCED ? "auto" : "smooth" });
    }
    renderDetail(T.step);
    const h = T.res.hops[T.step];
    /* the end of a trace has to look like the end: the step control says so, and a dropped
       packet is red on the chart where it stopped, not only a line in the panel */
    const last = T.step >= T.res.hops.length - 1,
      dropped = h.kind === "drop" || (last && !T.res.ok);
    const nx = $("#ptNext"),
      pv = $("#ptPrev");
    if (nx) {
      nx.disabled = last;
      nx.textContent = last ? (dropped ? "Dropped" : "End of the path") : "Next →";
    }
    if (pv) pv.disabled = T.step <= 0;
    ptPkt.material.map = dropped ? TEX_DROP : TEX_OK;
    ptPkt.material.needsUpdate = true;
    ptHalo.material.color.setHex(dropped ? RED : GOLD);
    const endNote = $("#ptEnd");
    if (endNote)
      endNote.innerHTML = last
        ? dropped
          ? `The packet is dropped at <b>${esc(h.name || "")}</b>. Run again after a change, or change the ends.`
          : `The packet arrives. <b>Run again</b> after a change, or <b>change the ends</b>.`
        : "";
    /* the envelope travels along the cable itself: the drawn curve is sampled, so it follows
       the link instead of cutting across the chart between two devices */
    const cable = (a, b) => {
      const L = links.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
      const out = [];
      if (L && L.curve) {
        const n = L.inter ? 30 : 10;
        for (let i = 0; i <= n; i++) out.push(L.curve.getPoint(i / n));
      } else out.push(curPos(a).clone(), curPos(b).clone());
      return out;
    };
    const prevHop = T.res.hops[T.step - 1];
    let pts = [];
    if (h.l2 && h.l2.length) {
      pts = cable(h.l2[0].d, h.l2[0].to);
      for (let i = 1; i < h.l2.length; i++) {
        const seg = cable(h.l2[i].d, h.l2[i].to);
        for (const q of seg.slice(1)) pts.push(q);
      }
    } else if (h.dev && prevHop && prevHop.dev && prevHop.dev !== h.dev) {
      pts = cable(prevHop.dev, h.dev);
    } else if (h.dev) {
      pts = [curPos(h.dev).clone()];
    }
    /* the last row is the host itself, which has no node of its own: the envelope stays where
       it arrived instead of vanishing at the end of the trace */
    if (!pts.length && h.kind === "host" && ptPkt.visible) pts = [ptPkt.position.clone()];
    if (h.dev && pts.length) {
      const top = curPos(h.dev).clone();
      top.y += 1.1;
      pts.push(top);
    }
    if (h.dev) {
      ring.visible = true;
      if (ring.material && ring.material.color) ring.material.color.setHex(h.assumed ? AMB : WHITE);
      ring.position.copy(curPos(h.dev));
      ring.position.y += 0.05;
      if (pts.length) pts[pts.length - 1].y += 0.9;
    }
    const cables = h.l2 && h.l2.length ? h.l2.length : 1;
    const total = REDUCED ? 0.01 : Math.min(2.4, 0.9 * cables + 0.4);
    /* time-based, not sample-based: the envelope covers the same cable in the same time on a
       slow machine as on a fast one */
    if (pts.length > 1) {
      const cum = [0];
      let len = 0;
      for (let i = 1; i < pts.length; i++) {
        len += pts[i].distanceTo(pts[i - 1]);
        cum.push(len);
      }
      ptRun = { pts, cum, len, t: 0, dur: total };
    } else ptRun = null;
    /* stepping with Next or Play follows the packet; the first framing of the whole path is
       left alone so the whole route stays in view until he starts stepping */
    if (h.dev && T.follow) follow(h.dev);
    ptPkt.visible = ptHalo.visible = !!pts.length;
    if (pts.length) {
      ptPkt.position.copy(pts[0]);
      ptHalo.position.copy(pts[0]);
    }
  }
  function follow(dev) {
    if (!dev || !dev.pos) return;
    const off = camera.position.clone().sub(controls.target);
    const keep = Math.min(1, 120 / Math.max(1, off.length()));
    startTween(dev.pos.clone().add(off.multiplyScalar(Math.max(0.55, keep))), dev.pos.clone(), 700);
  }
  function play() {
    if (!T.res) return;
    T.playing = !T.playing;
    const b = $("#ptPlay");
    if (b) b.textContent = T.playing ? "Pause" : "Play";
    if (T.playing) goto(0);
  }
  function tick(dt) {
    if (T.playing && ptRun === null && T.res) {
      if (T.step < T.res.hops.length - 1) goto(T.step + 1);
      else {
        T.playing = false;
        const b = $("#ptPlay");
        if (b) b.textContent = "Play";
      }
      return;
    }
    if (!ptRun || !ptPkt.visible) return;
    ptRun.t += dt;
    const k = Math.min(1, ptRun.t / ptRun.dur),
      d = k * ptRun.len;
    let i = 0;
    while (i < ptRun.cum.length - 2 && ptRun.cum[i + 1] < d) i++;
    const a = ptRun.pts[i],
      b = ptRun.pts[i + 1];
    if (!b) {
      ptRun = null;
      return;
    }
    const span = ptRun.cum[i + 1] - ptRun.cum[i] || 1;
    ptPkt.position.lerpVectors(a, b, Math.max(0, Math.min(1, (d - ptRun.cum[i]) / span)));
    ptHalo.position.copy(ptPkt.position);
    if (k >= 1) ptRun = null;
  }
  function paintPath() {
    clearHL();
    setDim(false);
    if (!T.res) {
      ptFilterLinks(new Set(links));
      ptRestoreSites();
      return;
    }
    const seen = new Set();
    for (const h of T.res.hops)
      for (const s of h.l2 || []) {
        const L = links.find(
          (L) => (L.a === s.d && L.b === s.to) || (L.a === s.to && L.b === s.d)
        );
        if (!L || seen.has(L)) continue;
        seen.add(L);
        const c = L.curve || new THREE.LineCurve3(curPos(s.d), curPos(s.to));
        hlCurve(c, h.assumed ? AMB : GRN, L.inter);
      }
    /* the HA links the workbook has (if any) stay, and the panel says why the packet does not
       cross them: HA traffic is firewall to firewall, not data */
    T.haLinks = links.filter((L) => isHALink(L));
    T.haCrossed = T.haLinks.filter((L) => seen.has(L));
    /* an assumed hop is marked on the chart too, next to the device it happened at */
    ptClearMarks();
    /* a firewall that is one half of a pair says which half it is, so the pair never reads as
       one anonymous box */
    const marked = new Set();
    for (const h of T.res.hops) {
      if (!h.ha || !h.dev || !h.dev.twin || marked.has(h.dev.twin)) continue;
      marked.add(h.dev.twin);
      const L = addLabel(
        "lb-dev",
        `<b style="color:#4a5b73">standby</b><small>${esc(h.ha.peer)}</small>`,
        curPos(h.dev.twin).clone().add(new THREE.Vector3(0, 5.2, 0)),
        0x6b7f9b
      );
      ptMarks.push(L);
    }
    for (const h of T.res.hops) {
      if (!h.assumed || !h.dev) continue;
      const L = addLabel(
        "lb-dev",
        `<b style="color:#8a6d3b">assumed ${esc(h.assumed.kind)}</b><small>${esc(h.name)}</small>`,
        curPos(h.dev).clone().add(new THREE.Vector3(0, 5.2, 0)),
        AMB
      );
      ptMarks.push(L);
    }
    /* everything the packet does not touch comes off the chart while the trace is up */
    ptFilterLinks(seen);
    const siteKeys = new Set();
    for (const h of T.res.hops) if (h.dev && h.dev.site) siteKeys.add(h.dev.site.key);
    for (const h of T.res.hops) if (h.endHost && h.endHost.site) siteKeys.add(h.endHost.site.key);
    if (T.src) siteKeys.add(T.src.kind === "dev" ? T.src.dev.site.key : T.src.ep.site ? T.src.ep.site.key : "");
    if (T.dstEp) siteKeys.add(T.dstEp.kind === "dev" ? T.dstEp.dev.site.key : T.dstEp.ep.site ? T.dstEp.ep.site.key : "");
    ptFilterSites(siteKeys);
    const c = new THREE.Box3();
    for (const h of T.res.hops) if (h.dev) c.expandByPoint(curPos(h.dev));
    if (!c.isEmpty()) {
      const ctr = c.getCenter(new THREE.Vector3()),
        r = c.getSize(new THREE.Vector3()).length();
      startTween(
        ctr.clone().add(new THREE.Vector3(0.5, 0.72, 0.62).normalize().multiplyScalar(Math.max(70, r * 1.5))),
        ctr,
        1100
      );
    }
    /* the detail of a firewall hop says whether the pair's HA link was crossed, so it is
       re-rendered once the chart has worked that out */
    const curHop = T.res.hops[T.step];
    if (curHop && curHop.ha) renderDetail(T.step);
  }

  /* ---- a configuration change moves the path, or ends it: re-walk and say what changed */
  const seqOf = (r) => r.hops.filter((h) => h.dev && h.kind === "l3").map((h) => h.name);
  const sameSeq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  let chTimer = null;
  function configChanged() {
    model.clear();
    segCache.clear();
    tables.clear();
    for (const k in VDOM_VLAN) delete VDOM_VLAN[k];
    if (!T.res || !T.src || !$("#ptOut")) return;
    const wasOk = T.res.ok,
      was = seqOf(T.res);
    const r = trace({ from: T.src, dst: T.dst, vrf: T.vrf || undefined, openFw: T.openFw });
    const now = seqOf(r);
    T.res = r;
    T.step = Math.min(Math.max(0, T.step), Math.max(0, r.hops.length - 1));
    renderTrace();
    paintPath();
    goto(T.step);
    if (!sameSeq(was, now) || wasOk !== r.ok) {
      const v = $("#ptVerdict");
      const msg = r.ok
        ? "The configuration changed: " + (was.length ? was.length + " → " : "") + now.length + " devices on the path now." + (was.join() !== now.join() ? " It no longer runs through " + was.filter((x) => !now.includes(x)).join(", ") + "." : "")
        : "The configuration changed and the packet no longer gets through: " + r.why;
      if (v) v.insertAdjacentHTML("afterend", `<p class="ptdiff">${esc(msg)}</p>`);
    }
  }
  const configTouched = () => {
    clearTimeout(chTimer);
    chTimer = setTimeout(configChanged, 120);
  };
  window.ptConfigChanged = configTouched;

  /* the button, next to Traffic flows */
  const btn = $("#bTrace");
  if (btn) btn.addEventListener("click", openTracer);

  return {
    open: openTracer,
    trace,
    tick,
    goto,
    configChanged,
    run: runTracer,
    result: () => T.res,
    state: () => T,
    __tables: () => tables,
    __seg: (n, k) => { const seg = segment(devs[n], k); return seg.att.map((x) => x.d.name + " " + x.i.k + " " + (x.i.ip || "-") + "/" + (x.i.len || "-")); },
    __vdom: () => VDOM_VLAN,
    __seed: () => { const out = {}; for (const k in LFW) out[k] = LFW[k].map(b => b[0] + ':' + JSON.stringify((b[3]||[]).map(r=>[r[0],r[1]]))); return out; },
    __dbg: (n) => { const d = devs[n]; const o = own(d); return { dName: d.name, own: o.name, hasCfg: !!o.cfg, modelKey: model.has(o.name), keys: [...model.keys()].filter(k=>k===o.name) }; },
    __model: () => model,
  };
})();
/* the render loop looks for window.PT: a top-level const is not a property of window */
window.PT = PT;
