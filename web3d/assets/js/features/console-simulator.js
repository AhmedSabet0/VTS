/* Config console for switches, routers and firewalls */
"use strict";

/* ---------------------------------------------------------------- config simulation: a console on every switch, router and firewall */
let SIMX = null;
/* The change set as the server evaluated it: which links it takes down, which devices it cuts
   off, which hosts lose their path, and the impact report. Every view reads this, so the chart,
   the 2D map and the panels can never disagree about what the change did. */
let SIMOV = null;
function simLinkDown(L) {
  return !!(SIMX && SIMX.linkDown(L));
}
function simConnDown(c, e) {
  return !!(SIMX && SIMX.connDown(c, e));
}
function applySim() {
  if (SIMX) SIMX.apply();
}
SIMX = (() => {
  const CLI_KINDS = new Set(["router", "usw", "asw", "fw"]);
  const own = (d) => (d && d.twin && !d.primary ? d.twin : d);
  const canCli = (d) => {
    const o = own(d);
    return !!(o && o.net && !o.synth && !o.hidden && !o.ghost && CLI_KINDS.has(o.kind) && o.cfg);
  };
  const isSw = (o) => o.kind === "asw" || o.kind === "usw";
  const isFw = (o) => o.kind === "fw";
  const isRt = (o) => o.kind === "router";

  /* ---- addressing helpers */
  const ipOk = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split(".").every((x) => +x < 256);
  const ip2n = (s) => s.split(".").reduce((a, x) => a * 256 + +x, 0);
  const n2ip = (n) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join(".");
  const len2m = (l) => n2ip(l ? 2 ** 32 - 2 ** (32 - l) : 0);
  const m2len = (m) => {
    const n = ip2n(m);
    let l = 0;
    while (l < 32 && Math.floor(n / 2 ** (31 - l)) % 2) l++;
    return len2m(l) === m ? l : -1;
  };
  const netOf = (ip, l) => {
    const n = ip2n(ip);
    return n2ip(n - (n % 2 ** (32 - l)));
  };
  const inNet = (ip, net, l) => netOf(ip, l) === netOf(net, l);

  /* ---- interface names */
  const IFT = [
    ["GigabitEthernet", "G", "Gi"],
    ["TenGigabitEthernet", "Te", "Te"],
    ["Port-channel", "Po", "Po"],
    ["Vlan", "Vlan", "Vl"],
    ["Loopback", "Lo", "Lo"],
  ];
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
  const typeOf = (k) =>
    IFT.find((t) => k.startsWith(t[1]) && /^\d/.test(k.slice(t[1].length))) || null;
  const longName = (k) => {
    const t = typeOf(k);
    return t ? t[0] + k.slice(t[1].length) : k;
  };
  const shortIf = (k) => {
    const t = typeOf(k);
    return t ? t[2] + k.slice(t[1].length) : k;
  };
  const ifOrder = (k) => {
    const t = typeOf(k),
      n = IFT.indexOf(t);
    return [n < 0 ? 9 : [0, 1, 2, 4, 3][n]].concat(
      (t ? k.slice(t[1].length) : k).split(/[/.]/).map((x) => +x || 0)
    );
  };
  const cmpIf = (a, b) => {
    const x = ifOrder(a),
      y = ifOrder(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] ?? -1) - (y[i] ?? -1);
      if (d) return d;
    }
    return 0;
  };
  const sortedIfs = (o) =>
    [...o.cfg.ifs.values()].sort((a, b) =>
      isFw(o) ? a.k.localeCompare(b.k, undefined, { numeric: true }) : cmpIf(a.k, b.k)
    );

  /* ---- VLAN lists */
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
  const vlText = (s) => {
    if (s === "all") return "1-4094";
    const a = [...s].sort((x, y) => x - y);
    if (!a.length) return "none";
    const r = [];
    for (let i = 0; i < a.length;) {
      let j = i;
      while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++;
      r.push(j - i >= 2 ? a[i] + "-" + a[j] : j > i ? a[i] + "," + a[j] : "" + a[i]);
      i = j + 1;
    }
    return r.join(",");
  };
  const allowedHas = (i, v) => i.allowed == null || i.allowed === "all" || i.allowed.has(v);
  const vname = (v) =>
    v === 1 ? "default" : v === 99 ? "MGMT" : "VLAN" + String(v).padStart(4, "0");

  /* ---- build a device config from the port mapping and the LLD */
  function build(o) {
    const cfg = {
      host: o.name,
      ifs: new Map(),
      vlans: new Map(),
      routes: [],
      startup: "",
      dirty: false,
      sess: null,
    };
    const sw = isSw(o),
      fw = isFw(o),
      members = o.twin ? [o, o.twin] : [o];
    for (const m of members)
      for (const p of m.ports) {
        const k = ikey(o, p.p);
        if (!k) continue;
        let i = cfg.ifs.get(k);
        if (i) {
          i.ports.push([m, p]);
          continue;
        }
        i = {
          k,
          ports: [[m, p]],
          phys: true,
          t: p.t,
          shut: false,
          ip: null,
          len: null,
          desc:
            p.dst && p.dst !== "—"
              ? ("to " + p.dst + (p.dp && p.dp !== "—" ? " " + p.dp : "")).slice(0, 200)
              : "",
        };
        if (sw) {
          const v = p.vlan;
          if (typeof v === "number") {
            i.mode = "access";
            i.vlan = i.vlan0 = v;
          } else if (v != null && /trunk|,/i.test(String(v))) {
            const s = parseVl(String(v).replace(/trunk/i, ""));
            i.mode = "trunk";
            i.allowed = i.allowed0 = s.size ? s : "all";
          } else if ((o.kind === "usw" && p._link) || p.t === "mgmt") i.mode = "routed";
          else {
            i.mode = "access";
            i.vlan = i.vlan0 = 1;
          }
          i.mode0 = i.mode;
        }
        if (fw) {
          i.type = "physical";
          i.allow = "";
          i.alias = "";
        }
        cfg.ifs.set(k, i);
      }
    if (!fw)
      for (const b of logicalBlocks(o))
        for (const r of b[3] || []) {
          const lab = String(r[0]),
            v1 = String(r[1] || ""),
            m = /(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?/.exec(v1);
          if (lab === "Static" && isRt(o)) {
            const nh = /(\d+\.\d+\.\d+\.\d+)/.exec(String(r[2] || ""));
            if (nh)
              for (const n of v1.split(/,\s*/)) {
                const x = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(n.trim());
                if (x)
                  cfg.routes.push({
                    net: x[1],
                    len: +x[2],
                    via: nh[1],
                    vrf: b[0] === "vpn1" ? "1" : null,
                  });
              }
            continue;
          }
          if (!m) continue;
          let k = null;
          const g = /^(?:Gi|G)(\d[\d/.]*)/.exec(lab),
            lo = /^Lo(\d+)/.exec(lab),
            vl = /^VLAN (\d+)\b/i.exec(lab);
          if (g) k = "G" + g[1];
          else if (lo) k = "Lo" + lo[1];
          else if (vl && sw) k = "Vlan" + vl[1];
          else continue;
          let i = cfg.ifs.get(k);
          if (!i) {
            if (k.startsWith("G") && !k.includes(".")) continue;
            i = {
              k,
              ports: [],
              phys: false,
              desc: String(r[2] || ""),
              shut: false,
              ip: null,
              len: null,
            };
            if (k.includes(".")) i.dot1q = +k.split(".")[1];
            cfg.ifs.set(k, i);
          }
          if (isRt(o) && i.vrf === undefined)
            i.vrf = b[0] === "vpn1" ? "1" : b[0] === "vpn500" ? "500" : null;
          if (!i.ip) {
            i.ip = m[1];
            i.len = m[2] ? +m[2] : k.startsWith("Lo") ? 32 : 24;
            if (!i.desc && r[2]) i.desc = String(r[2]);
            if (isRt(o) && b[0] === "vpn0" && i.len === 31) {
              const n = ip2n(i.ip);
              cfg.routes.push({ net: "0.0.0.0", len: 0, via: n2ip(n % 2 ? n - 1 : n + 1) });
            }
          }
        }
    if (o.ip && ![...cfg.ifs.values()].some((i) => i.ip === o.ip)) {
      let k = fw ? "mgmt" : sw ? (o.kind === "usw" ? "Vlan9" : "Vlan99") : "Lo99";
      if (fw && cfg.ifs.has(k) && !cfg.ifs.get(k).ports.some(([m, p]) => p.st === "Active"))
        k = "mgmt-vlan";
      let i = cfg.ifs.get(k);
      if (!i) {
        i = {
          k,
          ports: [],
          phys: false,
          desc: "management address from the IP list",
          shut: false,
          ip: null,
          len: null,
        };
        if (fw)
          Object.assign(i, { type: k === "mgmt" ? "physical" : "vlan", allow: "", alias: "" });
        cfg.ifs.set(k, i);
      }
      i.ip = o.ip;
      i.len = /^100\.(12[5-7]|65)\./.test(o.ip) ? 29 : 24;
      if (fw) i.allow = "ping https ssh";
      if (isRt(o)) i.vrf = "500";
    }
    if (sw) {
      const add = (v) => {
        if (v >= 1 && v <= 4094 && !cfg.vlans.has(v)) cfg.vlans.set(v, vname(v));
      };
      add(1);
      for (const i of cfg.ifs.values()) {
        if (i.mode === "access") add(i.vlan);
        if (i.mode === "trunk" && i.allowed !== "all") i.allowed.forEach(add);
        if (/^Vlan\d+$/.test(i.k)) add(+i.k.slice(4));
      }
    }
    applyFit(o, cfg);
    cfg.sess = {
      mode: fw ? "f" : "user",
      hist: [],
      hp: 0,
      log: [],
      ifk: null,
      vlan: null,
      stage: null,
    };
    return cfg;
  }
  const owners = [];
  const FIT = new Map(); // "device|port" -> "routed" or the VLANs its trunk has to carry
  function buildAll() {
    owners.length = 0;
    for (const n in devs) {
      const d = devs[n];
      if (own(d) !== d || d.synth || d.hidden || d.ghost || !CLI_KINDS.has(d.kind)) continue;
      d.cfg = build(d);
      owners.push(d);
    }
    fitDesign();
    for (const d of owners) d.cfg.startup = runText(d);
  }
  /* The port mapping names one VLAN per port, and two kinds of port need more than that to work:
     a port facing dot1q sub-interfaces has to be a trunk that carries every one of them, and the
     management link between an underlay switch and an edge is routed. Without this the console
     shows, and the packet simulator forwards through, a configuration that cannot work. */
  function fitDesign() {
    const vlansFor = (o, i) => {
      const out = new Set();
      let routed = false;
      for (const [m, p] of i.ports) {
        const L = p._link;
        if (!L) {
          /* the ESXi hosts of the controllers are managed on VLAN 9 (LLD) */
          if (o.kind === "usw" && /ESXi/i.test(p.role || "")) out.add(9);
          continue;
        }
        const far = own(L.a === m ? L.b : L.a),
          fp = L.a === m ? L.pb : L.pa;
        if (!far || !far.cfg) continue;
        if (isRt(far)) {
          const k = ikey(far, String(fp).replace(/ \(SFP\)$/, ""));
          for (const x of far.cfg.ifs.values()) if (x.dot1q && x.k.split(".")[0] === k) out.add(x.dot1q);
          const base = far.cfg.ifs.get(k);
          if (o.kind === "usw" && base && base.ip && base.len === 31) routed = true;
        }
        if (isFw(far) && o.kind === "asw" && i.mode === "trunk" && FWL3[o.site.key]) {
          const svc = FWL3[o.site.key].SERVICE || {};
          if (svc[20]) out.add(20);
        }
      }
      return { out, routed };
    };
    for (const o of owners) {
      if (!isSw(o)) continue;
      for (const i of o.cfg.ifs.values()) {
        if (!i.phys || i.mode === "routed") continue;
        const { out, routed } = vlansFor(o, i);
        if (routed) {
          FIT.set(o.name + "|" + i.k, "routed");
          continue;
        }
        if (!out.size || (i.mode === "trunk" && i.allowed === "all")) continue;
        if (i.mode === "access" && i.vlan > 1) out.add(i.vlan);
        if (i.mode === "trunk") i.allowed.forEach((v) => out.add(v));
        FIT.set(o.name + "|" + i.k, out);
      }
    }
    for (const o of owners) applyFit(o, o.cfg);
  }
  /* worked out once from the design, then part of every baseline build() hands out: a change is
     measured against the network as it works, not against the bare spreadsheet */
  function applyFit(o, cfg) {
    if (!FIT.size || !isSw(o)) return;
    for (const i of cfg.ifs.values()) {
      const f = FIT.get(o.name + "|" + i.k);
      if (!f) continue;
      delete i.vlan;
      delete i.vlan0;
      if (f === "routed") {
        i.mode = i.mode0 = "routed";
        continue;
      }
      i.mode = i.mode0 = "trunk";
      i.allowed = i.allowed0 = new Set(f);
      for (const v of f) if (!cfg.vlans.has(v)) cfg.vlans.set(v, vname(v));
    }
  }

  /* ---- state of links, ports and hosts */
  for (const n in devs)
    for (const p of devs[n].ports)
      if (p._link) (p._link.ends = p._link.ends || []).push([devs[n], p]);
  const ifaceOf = (m, p) => {
    const o = own(m);
    return o && o.cfg ? o.cfg.ifs.get(ikey(o, p.p)) : null;
  };
  const lkey = (L) => `${L.a.name}|${L.pa}|${L.b.name}|${L.pb}`;
  const hkey = (e) => e.name + "|" + (e.ip || "");
  const linkDown = (L) => {
    if (SIMOV && SIMOV.linkStates) {
      const st = SIMOV.linkStates[lkey(L)];
      if (st) return st === "down";
    }
    return (L.ends || []).some(([m, p]) => {
      const i = ifaceOf(m, p);
      return !!(i && i.shut);
    });
  };
  function connDown(c, e) {
    if (SIMOV && e && SIMOV.hosts.has(hkey(e))) return true;
    const i = ifaceOf(c.dev, c.port);
    if (!i) return false;
    if (i.shut) return true;
    const o = own(c.dev);
    if (i.mode0 === "access" && i.mode === "trunk") return true;
    if (i.mode0 === "trunk" && i.mode === "access")
      return !(e && e.vlan != null && i.vlan === e.vlan);
    if (i.mode === "access") {
      if (i.vlan0 != null && i.vlan !== i.vlan0) return true;
      if (o.cfg.vlans.size && !o.cfg.vlans.has(i.vlan)) return true;
    }
    if (
      i.mode === "trunk" &&
      e &&
      e.vlan != null &&
      (i.allowed0 === "all" || (i.allowed0 && i.allowed0.has(e.vlan))) &&
      !allowedHas(i, e.vlan)
    )
      return true;
    return false;
  }
  function lineUp(o, i) {
    if (i.shut) return false;
    if (i.k.includes(".") && !isFw(o)) {
      const par = o.cfg.ifs.get(i.k.split(".")[0]);
      return par ? lineUp(o, par) : true;
    }
    if (!i.phys) return true;
    return i.ports.some(([m, p]) => p.st === "Active" && (p._link ? !linkDown(p._link) : !!p._ep));
  }
  function swStatus(o, i) {
    if (i.shut) return "disabled";
    if (i.mode === "access" && !o.cfg.vlans.has(i.vlan)) return "inactive";
    return lineUp(o, i) ? "connected" : "notconnect";
  }
  const brief = (o, i) =>
    i.shut ? ["administratively down", "down"] : lineUp(o, i) ? ["up", "up"] : ["down", "down"];
  function carried(sw, e) {
    if (sw.kind !== "asw" || e.vlan == null) return true;
    const o = own(sw);
    if (!o.cfg) return true;
    const ups = [...o.cfg.ifs.values()].filter((i) =>
      i.ports.some(
        ([m, p]) =>
          p._link && !p._link.backup && p.st === "Active" && !(p._peer && own(p._peer) === o)
      )
    );
    if (!ups.length) return true;
    return ups.some(
      (i) =>
        !i.shut &&
        i.ports.some(([m, p]) => p._link && !linkDown(p._link)) &&
        (i.mode === "routed" ||
          (i.mode === "trunk" && allowedHas(i, e.vlan)) ||
          (i.mode === "access" && i.vlan === e.vlan))
    );
  }
  function ipMap() {
    const M = new Map();
    for (const o of owners)
      for (const i of o.cfg.ifs.values()) if (i.ip && !M.has(i.ip)) M.set(i.ip, [o, i]);
    return M;
  }
  function hostUp(e, R, ipm) {
    const gw = e.rec && e.rec.gw;
    if (gw && BASE && BASE.ipm.has(gw)) {
      const x = ipm.get(gw);
      if (!x || !lineUp(x[0], x[1]) || !(R.has(x[0]) || (x[0].twin && R.has(x[0].twin))))
        return false;
    }
    return e.conns.some(
      (c) => c.port.st === "Active" && R.has(c.dev) && !connDown(c, e) && carried(c.dev, e)
    );
  }
  let BASE = null,
    LAST = null;
  function evalNet() {
    const R = reach(null),
      ipm = ipMap(),
      hostsUp = new Set();
    for (const e of eps) if (hostUp(e, R, ipm)) hostsUp.add(e);
    if (SIMOV) for (const e of eps) if (SIMOV.hosts.has(hkey(e))) hostsUp.delete(e);
    return { R, ipm, hostsUp, ld: new Set(links.filter((L) => !L.backup && linkDown(L))) };
  }

  /* the simulated mark every view shares: the amber badge on the device the change set reaches,
     and the logical lines the change set takes down. Amber, never red on its own: red is a state,
     amber says it was made in the console. */
  function markSim() {
    const touched = new Set();
    if (SIMOV) {
      for (const n in SIMOV.ports) touched.add(n);
      for (const n of SIMOV.devices) touched.add(n);
    }
    for (const n in devs) {
      const d = devs[n];
      if (!d.label || !d.label.el) continue;
      const on = touched.has(n) || !!(d.twin && touched.has(d.twin.name));
      if (on) d.label.el.dataset.sim = "1";
      else delete d.label.el.dataset.sim;
    }
    const pairs = new Set();
    if (SIMOV)
      for (const x of SIMOV.impact.links_lost || []) pairs.add([x.a, x.b].sort().join("~"));
    for (const LL of typeof logicLinks === "undefined" ? [] : logicLinks) {
      const mat = LL.obj && LL.obj.material;
      if (!mat || !mat.color) continue;
      const down =
        !!SIMOV &&
        (SIMOV.devices.has(LL.a.name) ||
          SIMOV.devices.has(LL.b.name) ||
          pairs.has([LL.a.name, LL.b.name].sort().join("~")));
      if (down) {
        if (LL._c0 == null) LL._c0 = mat.color.getHex();
        mat.color.setHex(RED);
      } else if (LL._c0 != null) {
        mat.color.setHex(LL._c0);
        LL._c0 = null;
      }
      if (LL.lb && LL.lb.el) {
        if (down) LL.lb.el.dataset.sim = "1";
        else delete LL.lb.el.dataset.sim;
      }
    }
  }

  /* ---- paint the 3D scene */
  function apply() {
    const E = evalNet();
    LAST = E;
    for (const L of links) {
      const mat = L.obj && L.obj.material;
      if (!mat || !mat.color) continue;
      const dn = linkDown(L);
      if (dn) {
        if (L._c0 == null) L._c0 = mat.color.getHex();
        mat.color.setHex(RED);
      } else if (L._c0 != null) {
        mat.color.setHex(L._c0);
        L._c0 = null;
      }
    }
    /* what the change set takes away, exactly as the server evaluated it: the views never work
       it out again for themselves, so the chart, the logical view, the map and the report can
       not disagree about which device is cut off */
    const lostDevs = SIMOV ? SIMOV.devices : new Set(),
      lostHosts = SIMOV ? SIMOV.hosts : new Set();
    const ims = new Set();
    for (const e of eps) {
      if (!e.im) continue;
      const bad = lostHosts.has(hkey(e));
      if (bad) {
        e.im.setColorAt(e.idx, new THREE.Color(RED));
        ims.add(e.im);
      } else if (e._simBad) {
        e.im.setColorAt(e.idx, new THREE.Color(e.color));
        ims.add(e.im);
      }
      e._simBad = bad;
    }
    ims.forEach((im) => {
      im.instanceColor.needsUpdate = true;
    });
    /* the logical view merges a stack or an HA pair into one node: that node is only down when
       every member is, so a lost member with a live partner does not paint the node red */
    const merged = typeof mode !== "undefined" && mode === "logical";
    for (const d of netDevs()) {
      if (!d.body) continue;
      const bad =
        !d.ghost && lostDevs.has(d.name) && !(merged && d.twin && !lostDevs.has(d.twin.name));
      if (bad) {
        if (!d._simT)
          d._simT = [d.body.emissive.getHex(), d.body.emissiveIntensity, d.body.color.getHex()];
        d.body.emissive.setHex(RED);
        d.body.emissiveIntensity = PLAIN ? 0.35 : 0.9;
        if (PLAIN) d.body.color.setHex(RED);
      } else if (d._simT) {
        d.body.emissive.setHex(d._simT[0]);
        d.body.emissiveIntensity = d._simT[1];
        d.body.color.setHex(d._simT[2]);
        d._simT = null;
      }
      /* the logical view draws a router or a firewall as its routing layers, with the body
         hidden: the same device has to read the same way there */
      if (d.stack)
        for (const lm of d.stack.children) {
          const mm = lm.material;
          if (!mm || !mm.emissive) continue;
          if (bad) {
            if (!lm._simL)
              lm._simL = [mm.emissive.getHex(), mm.emissiveIntensity, mm.color.getHex()];
            mm.emissive.setHex(RED);
            mm.emissiveIntensity = 0.9;
            mm.color.setHex(RED);
          } else if (lm._simL) {
            mm.emissive.setHex(lm._simL[0]);
            mm.emissiveIntensity = lm._simL[1];
            mm.color.setHex(lm._simL[2]);
            lm._simL = null;
          }
        }
    }
    markSim();
    for (const n in devs) {
      const d = devs[n];
      if (!own(d).cfg) continue;
      const sig = d.ports
        .map((p) => {
          const i = ifaceOf(d, p);
          p._shut = !!(i && i.shut);
          p._vb = i && i.mode === "access" && i.vlan0 != null && i.vlan !== i.vlan0 ? i.vlan : null;
          return p._shut ? 1 : 0;
        })
        .join("");
      // the lamps of the ports it shut turn red
      if (d._sig !== undefined && sig !== d._sig) DEVICE.paint(d);
      d._sig = sig;
    }
    bar();
    /* the packet tracer walks the configuration: tell it the configuration moved */
    if (typeof window.ptConfigChanged === "function") window.ptConfigChanged();
    return E;
  }

  /* ---- the console */
  const STATE = { n: 0, devs: new Set() };
  let CUR = null;
  const S = () => CUR.cfg.sess;
  const I = () => CUR.cfg.ifs.get(S().ifk);
  const host = () => CUR.cfg.host;
  function promptText() {
    const s = S(),
      h = host();
    if (isFw(CUR))
      return (
        h +
        (s.mode === "f"
          ? " # "
          : s.mode === "fi"
            ? " (interface) # "
            : s.mode === "fe"
              ? ` (${s.ifk}) # `
              : " (global) # ")
      );
    return (
      h +
      ({ user: ">", priv: "#", config: "(config)#", vlan: "(config-vlan)#" }[s.mode] ||
        (String(s.ifk).includes(".") ? "(config-subif)#" : "(config-if)#"))
    );
  }
  let T = null;
  function out(text, cls) {
    if (!CUR || !CUR.cfg) return;
    const s = CUR.cfg.sess;
    s.log.push([text, cls || ""]);
    if (s.log.length > 1500) s.log.splice(0, 300);
    if (T && !T.box.hidden) addLine(text, cls);
  }
  function addLine(text, cls) {
    const el = document.createElement("span");
    if (cls) el.className = cls;
    el.textContent = text + "\n";
    T.out.appendChild(el);
    while (T.out.childNodes.length > 1500) T.out.removeChild(T.out.firstChild);
    T.out.scrollTop = T.out.scrollHeight;
  }
  const err = (t) => out(t, "err"),
    note = (t) => out(t, "note"),
    log = (t) => out(t, "log");

  /* ---- command grammar: lowercase words are keywords, uppercase words are values */
  const PH = {
    N: (t) => /^\d+$/.test(t),
    VL: (t) => /^\d+([,-]\d+)*$/.test(t),
    IP: ipOk,
    MASK: ipOk,
    WORD: () => true,
    FIF: (t) => /^[\w.-]+$/.test(t),
    CIDR: (t) =>
      /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(t) && ipOk(t.split("/")[0]) && +t.split("/")[1] <= 32,
  };
  const PHD = {
    IF: "<interface>  e.g. gi1/0/5, vlan 99, lo0",
    N: "<1-4094>",
    VL: "WORD  VLAN list, e.g. 10,20-30",
    IP: "A.B.C.D",
    MASK: "A.B.C.D  network mask",
    WORD: "WORD",
    REST: "LINE",
    QS: "<string>",
    FIF: "<name>  interface name",
    CIDR: "A.B.C.D/len",
  };
  const KWD = {
    enable: "Turn on privileged commands",
    disable: "Turn off privileged commands",
    exit: "Exit from the current mode",
    logout: "Exit from the EXEC",
    end: "Exit to privileged EXEC mode",
    show: "Show running system information",
    ping: "Send echo messages",
    traceroute: "Trace route to destination",
    configure: "Enter configuration mode",
    terminal: "Terminal settings / configure from the terminal",
    "config-transaction": "Enter configuration mode (SD-WAN)",
    write: "Write running configuration to memory",
    memory: "Write to NV memory",
    copy: "Copy from one file to another",
    "running-config": "Current operating configuration",
    "startup-config": "Contents of startup configuration",
    interface: "Select an interface",
    interfaces: "Interface status and configuration",
    ip: "IP information",
    brief: "Brief summary",
    status: "Show interface line status",
    trunk: "Show interface trunk information",
    description: "Interface description",
    vlan: "VLAN information",
    cdp: "CDP information",
    neighbors: "CDP neighbor entries",
    route: "IP routing table",
    version: "System hardware and software status",
    length: "Set number of lines on a screen",
    hostname: "Set system's network name",
    no: "Negate a command or set its defaults",
    do: "To run exec commands in config mode",
    shutdown: "Shutdown the selected interface",
    switchport: "Set switching mode characteristics",
    mode: "Set trunking mode of the interface",
    access: "Set access mode characteristics",
    allowed: "Set allowed VLAN characteristics when in trunking mode",
    add: "add VLANs to the current list",
    remove: "remove VLANs from the current list",
    all: "all VLANs",
    none: "no VLANs",
    address: "Set the IP address of an interface",
    encapsulation: "Set encapsulation type for an interface",
    dot1q: "IEEE 802.1Q Virtual LAN",
    name: "ASCII name of the VLAN",
    config: "Configure object.",
    system: "Configure system settings.",
    global: "Configure global attributes.",
    get: "Get dynamic and system information.",
    execute: "Execute static commands.",
    edit: "Add/edit a table value.",
    set: "Modify value.",
    unset: "Set to default value.",
    next: "Configure next table entry.",
    abort: "End and discard last config.",
    physical: "Physical interface status.",
    up: "Enable.",
    down: "Disable.",
    alias: "Alias.",
    allowaccess: "Permitted types of management access.",
    vlanid: "VLAN ID.",
    delete: "Delete table entry.",
  };
  const sp = (m, w, f, g) => ({ m: m.split(" "), w: w.split(" "), f, g });
  const SW = (o) => isSw(o),
    RT = (o) => isRt(o),
    L3 = (o) => o.kind !== "asw";
  const SPECS = [
    sp("user", "enable", () => {
      S().mode = "priv";
    }),
    sp("priv", "disable", () => {
      S().mode = "user";
    }),
    sp("user priv", "exit", logoutCisco),
    sp("user priv", "logout", logoutCisco),
    sp("priv", "show running-config", () => out(runText(CUR))),
    sp("priv", "show running-config interface IF", (a) => {
      const i = getIf(a[0]);
      if (i) out(runIfText(i));
    }),
    sp("priv", "show startup-config", () =>
      out(
        CUR.cfg.startup
          .replace("Current configuration :", "Using")
          .replace(/Using (\d+) bytes/, "Using $1 out of 2097152 bytes")
      )
    ),
    sp("user priv", "show ip interface brief", () => out(ipBrief())),
    sp("user priv", "show interfaces status", () => out(ifStatus()), SW),
    sp("user priv", "show interfaces trunk", () => out(ifTrunk()), SW),
    sp("user priv", "show interfaces description", () => out(ifDesc())),
    sp("user priv", "show interfaces IF", (a) => {
      const i = getIf(a[0]);
      if (i) out(ifDetail(i));
    }),
    sp("user priv", "show vlan brief", () => out(vlanBrief()), SW),
    sp("user priv", "show vlan", () => out(vlanBrief()), SW),
    sp("user priv", "show cdp neighbors", () => out(cdp())),
    sp("user priv", "show ip route", () => ipRoute(null), L3),
    sp(
      "user priv",
      "show ip route vrf WORD",
      (a) => {
        if (!vrfsOf(CUR).includes(a[0])) return err(`% IP routing table ${a[0]} does not exist`);
        ipRoute(a[0]);
      },
      RT
    ),
    sp("user priv", "show vrf", () => out(showVrf()), RT),
    sp("user priv", "show ip vrf", () => out(showVrf()), RT),
    sp("user priv", "ping vrf WORD IP", (a) => ping(a[1], a[0]), RT),
    sp("user priv", "show version", () => out(version())),
    sp("user priv", "ping IP", (a) => ping(a[0])),
    sp("user priv", "traceroute IP", (a) => trace(a[0])),
    sp("user priv", "terminal length N", () => {}),
    sp("priv", "configure terminal", enterConfig),
    sp("priv", "config-transaction", enterConfig, RT),
    sp("priv", "write memory", wr),
    sp("priv", "write", wr),
    sp("priv", "copy running-config startup-config", () => {
      out("Destination filename [startup-config]? ");
      wr();
    }),
    sp("config", "hostname WORD", (a) => {
      if (!/^[A-Za-z][\w-]{0,62}$/.test(a[0]))
        return err("% Hostname contains one or more illegal characters.");
      CUR.cfg.host = a[0];
      changed();
    }),
    sp("config if vlan", "interface IF", (a) => enterIf(a[0])),
    sp("config", "no interface IF", (a) => noIf(a[0])),
    sp("config if vlan", "vlan N", (a) => enterVlan(+a[0]), SW),
    sp("config", "no vlan N", (a) => noVlan(+a[0]), SW),
    sp("config", "ip route IP MASK IP", (a) => addRoute(a[0], a[1], a[2]), L3),
    sp("config", "no ip route IP MASK IP", (a) => delRoute(a[0], a[1], a[2]), L3),
    sp("config", "ip route vrf WORD IP MASK IP", (a) => addRoute(a[1], a[2], a[3], a[0]), RT),
    sp("config", "no ip route vrf WORD IP MASK IP", (a) => delRoute(a[1], a[2], a[3], a[0]), RT),
    sp("if", "vrf forwarding WORD", (a) => setVrf(a[0]), RT),
    sp("if", "no vrf forwarding", () => setVrf(null), RT),
    sp("config if vlan", "do REST", (a, toks) => runLine(a[0], true, toks[1].i)),
    sp("config if vlan", "exit", () => {
      S().mode = S().mode === "config" ? "priv" : "config";
    }),
    sp("config if vlan", "end", endCfg),
    sp("if", "description REST", (a) => {
      I().desc = a[0].slice(0, 200);
      changed();
    }),
    sp("if", "no description", () => {
      I().desc = "";
      changed();
    }),
    sp("if", "shutdown", () => setShut(true)),
    sp("if", "no shutdown", () => setShut(false)),
    sp("if", "switchport mode access", () => swMode("access"), SW),
    sp("if", "switchport mode trunk", () => swMode("trunk"), SW),
    sp("if", "switchport access vlan N", (a) => accVlan(+a[0]), SW),
    sp("if", "no switchport access vlan", () => accVlan(1), SW),
    sp("if", "switchport trunk allowed vlan VL", (a) => trunkAllowed("set", a[0]), SW),
    sp("if", "switchport trunk allowed vlan add VL", (a) => trunkAllowed("add", a[0]), SW),
    sp("if", "switchport trunk allowed vlan remove VL", (a) => trunkAllowed("remove", a[0]), SW),
    sp("if", "switchport trunk allowed vlan all", () => trunkAllowed("all"), SW),
    sp("if", "switchport trunk allowed vlan none", () => trunkAllowed("none"), SW),
    sp("if", "ip address IP MASK", (a) => ipAddr(a[0], a[1])),
    sp("if", "no ip address", () => {
      const i = I();
      if (!i.ip) return;
      i.ip = null;
      i.len = null;
      changed();
    }),
    sp(
      "if",
      "encapsulation dot1q N",
      (a) => {
        const i = I();
        if (!i.k.includes("."))
          return err(
            "% Encapsulation is only supported on a subinterface, e.g. interface gi0/0/3.102"
          );
        i.dot1q = +a[0];
        changed();
      },
      RT
    ),
    sp("vlan", "name WORD", (a) => {
      CUR.cfg.vlans.set(S().vlan, a[0].slice(0, 32));
      changed();
    }),
    // FortiOS
    sp("f", "config system interface", () => {
      S().mode = "fi";
    }),
    sp("f", "config system global", () => {
      S().mode = "fg";
      S().stage = { host: host() };
    }),
    sp("f", "show", () => out(fwFull())),
    sp("f", "show system interface", () => out(fwShow(sortedIfs(CUR)))),
    sp("f", "show system interface FIF", (a) => {
      const i = CUR.cfg.ifs.get(a[0].toLowerCase());
      if (!i) return ferr3();
      out(fwShow([i]));
    }),
    sp("f", "get system interface physical", () => out(fwPhys())),
    sp("f", "get system status", () => out(fwStatus())),
    sp("f", "execute ping IP", (a) => fping(a[0])),
    sp("f", "execute traceroute IP", (a) => trace(a[0])),
    sp("f", "exit", () => {
      out("");
      note("Session closed. Press Enter to log in again.");
    }),
    sp("fi", "edit FIF", (a) => fedit(a[0])),
    sp("fi", "show", () => out(fwShow(sortedIfs(CUR)))),
    sp("fi", "end", () => {
      S().mode = "f";
    }),
    sp("fe", "set status up", () => {
      S().stage.shut = false;
    }),
    sp("fe", "set status down", () => {
      S().stage.shut = true;
    }),
    sp("fe", "set alias QS", (a) => {
      S().stage.alias = a[0].slice(0, 25);
    }),
    sp("fe", "set description QS", (a) => {
      S().stage.desc = a[0].slice(0, 255);
    }),
    sp("fe", "set ip IP MASK", (a) => fip(a[0], a[1])),
    sp("fe", "set ip CIDR", (a) => {
      const [ip, l] = a[0].split("/");
      fip(ip, len2m(+l));
    }),
    sp("fe", "set allowaccess QS", (a) => {
      S().stage.allow = a[0];
    }),
    sp("fe", "set vlanid N", (a) => {
      const st = S().stage;
      if (st.type !== "vlan") return ferr61("vlanid");
      st.vlanid = +a[0];
    }),
    sp("fe", "set interface FIF", (a) => {
      const st = S().stage;
      if (st.type !== "vlan") return ferr61("interface");
      if (!CUR.cfg.ifs.has(a[0].toLowerCase())) return ferr3();
      st.parent = a[0].toLowerCase();
    }),
    sp("fe", "unset ip", () => {
      Object.assign(S().stage, { ip: null, len: null });
    }),
    sp("fe", "unset alias", () => {
      S().stage.alias = "";
    }),
    sp("fe", "unset description", () => {
      S().stage.desc = "";
    }),
    sp("fe", "unset status", () => {
      S().stage.shut = false;
    }),
    sp("fe", "show", () => out(fwShow([S().stage]))),
    sp("fe", "get", () => out(fwGet(S().stage))),
    sp("fe", "next", () => {
      fcommit();
      S().mode = "fi";
    }),
    sp("fe", "end", () => {
      fcommit();
      S().mode = "f";
    }),
    sp("fe", "abort", () => {
      S().stage = null;
      S().mode = "fi";
    }),
    sp("fg", "set hostname WORD", (a) => {
      if (!/^[A-Za-z][\w-]{0,34}$/.test(a[0])) return ferr61(a[0]);
      S().stage.host = a[0];
    }),
    sp("fg", "show", () => out(`config system global\n    set hostname "${S().stage.host}"\nend`)),
    sp("fg", "end", () => {
      const h = S().stage.host;
      S().stage = null;
      S().mode = "f";
      if (h !== host()) {
        CUR.cfg.host = h;
        changed();
      }
    }),
    sp("fg", "abort", () => {
      S().stage = null;
      S().mode = "f";
    }),
  ];
  const specsFor = (mode, o) => SPECS.filter((s) => s.m.includes(mode) && (!s.g || s.g(o)));
  function tokenize(line) {
    const outT = [],
      re = /"([^"]*)"?|(\S+)/g;
    let m;
    while ((m = re.exec(line))) outT.push({ s: m[1] != null ? m[1] : m[2], i: m.index });
    return outT;
  }
  function walk(w, toks, line) {
    let j = 0,
      ex = 0;
    const args = [];
    for (let k = 0; k < w.length; k++) {
      const e = w[k];
      if (j >= toks.length) return { end: true, j, k };
      const t = toks[j].s;
      if (/^[a-z]/.test(e)) {
        const tl = t.toLowerCase();
        if (!e.startsWith(tl)) return { j, k };
        if (e === tl) ex++;
        j++;
        continue;
      }
      if (e === "REST") {
        args.push(line.slice(toks[j].i).trim());
        j = toks.length;
        continue;
      }
      if (e === "QS") {
        args.push(
          toks
            .slice(j)
            .map((x) => x.s)
            .join(" ")
        );
        j = toks.length;
        continue;
      }
      if (e === "IF") {
        const one = ciscoKey(t),
          two = j + 1 < toks.length && /^[a-z-]+$/i.test(t) ? ciscoKey(t + toks[j + 1].s) : null;
        if (one) {
          args.push(one);
          j++;
          continue;
        }
        if (two) {
          args.push(two);
          j += 2;
          continue;
        }
        return { j, k };
      }
      if (!PH[e](t)) return { j, k };
      args.push(t);
      j++;
    }
    return j === toks.length ? { done: true, args, ex, j, k: w.length } : { j, k: w.length };
  }
  function runLine(line, viaDo, off) {
    if (!viaDo && /\?$/.test(line)) return help(line.slice(0, -1));
    const fw = isFw(CUR),
      s = S(),
      toks = tokenize(line);
    if (!toks.length) return;
    const avail = specsFor(viaDo ? "priv" : s.mode, CUR),
      R = avail.map((sp) => ({ sp, r: walk(sp.w, toks, line) }));
    const ok = R.filter((x) => x.r.done);
    if (ok.length) {
      const best = Math.max(...ok.map((x) => x.r.ex)),
        top = ok.filter((x) => x.r.ex === best);
      if (top.length > 1)
        return err(
          fw
            ? `command parse error before '${toks[0].s}'\nCommand fail. Return code -61`
            : `% Ambiguous command:  "${line.trim()}"`
        );
      return top[0].sp.f(top[0].r.args, toks, line);
    }
    if (R.some((x) => x.r.end))
      return err(
        fw
          ? "command parse error: incomplete command\nCommand fail. Return code -61"
          : "% Incomplete command."
      );
    const j = Math.max(0, ...R.map((x) => x.r.j)),
      tok = toks[Math.min(j, toks.length - 1)];
    if (fw) return err(`command parse error before '${tok.s}'\nCommand fail. Return code -61`);
    if (viaDo) return err("% Invalid input detected at '^' marker.");
    return err(
      " ".repeat(promptText().length + (off || 0) + (j < toks.length ? tok.i : line.length)) +
        "^\n% Invalid input detected at '^' marker."
    );
  }
  function help(line) {
    const trail = !line.trim() || /\s$/.test(line),
      toks = tokenize(line),
      done = trail ? toks : toks.slice(0, -1),
      part = trail ? "" : toks[toks.length - 1].s.toLowerCase();
    const seen = new Map();
    for (const sp of specsFor(S().mode, CUR)) {
      const r = walk(sp.w, done, line);
      const k = r.done ? sp.w.length : r.end ? r.k : -1;
      if (k < 0) continue;
      const e = sp.w[k];
      if (e == null) {
        if (!part) seen.set("<cr>", "");
        continue;
      }
      if (/^[a-z]/.test(e)) {
        if (e.startsWith(part)) seen.set(e, KWD[e] || "");
      } else if (!part || e === "IF" || (PH[e] ? PH[e](part) : true)) seen.set(PHD[e] || e, "");
    }
    if (!seen.size)
      return isFw(CUR)
        ? err("command parse error before '" + (part || "?") + "'")
        : err("% Unrecognized command");
    const w = Math.max(...[...seen.keys()].map((k) => k.length)) + 2;
    out(
      [...seen]
        .sort((a, b) => (a[0] === "<cr>" ? 1 : b[0] === "<cr>" ? -1 : a[0].localeCompare(b[0])))
        .map(([k, d]) => "  " + k.padEnd(w) + d)
        .join("\n")
    );
  }
  function complete(line) {
    const toks = tokenize(line);
    if (!toks.length || /\s$/.test(line)) return line;
    const done = toks.slice(0, -1),
      last = toks[toks.length - 1],
      part = last.s.toLowerCase(),
      c = new Set();
    for (const sp of specsFor(S().mode, CUR)) {
      const r = walk(sp.w, done, line);
      const k = r.done ? sp.w.length : r.end ? r.k : -1;
      if (k < 0 || k >= sp.w.length) continue;
      const e = sp.w[k];
      if (/^[a-z]/.test(e) && e.startsWith(part)) c.add(e);
      if (e === "FIF") for (const x of CUR.cfg.ifs.keys()) if (x.startsWith(part)) c.add(x);
      if (e === "IF") {
        const kk = ciscoKey(part);
        if (kk && CUR.cfg.ifs.has(kk)) c.add(longName(kk));
        else if (/^[a-z-]+$/.test(part))
          for (const t of IFT)
            if (
              t[0].toLowerCase().startsWith(part) &&
              [...CUR.cfg.ifs.keys()].some((x) => typeOf(x) === t)
            )
              c.add(t[0] + "\u0000");
      }
    }
    if (c.size === 1) {
      const w = [...c][0];
      return line.slice(0, last.i) + (w.endsWith("\u0000") ? w.slice(0, -1) : w + " ");
    }
    if (c.size > 1) {
      const a = [...c];
      let p = a[0];
      for (const x of a) while (!x.startsWith(p)) p = p.slice(0, -1);
      if (p.length > part.length) return line.slice(0, last.i) + p;
      out(promptText() + line);
      out(a.sort().join("  "));
    }
    return line;
  }

  /* ---- Cisco handlers */
  function logoutCisco() {
    S().mode = "user";
    out("");
    out(host() + " con0 is now available", "dim");
    out("");
    out("Press RETURN to get started.", "dim");
  }
  function enterConfig() {
    S().mode = "config";
    out("Enter configuration commands, one per line.  End with CNTL/Z.");
  }
  function endCfg() {
    S().mode = "priv";
    log("%SYS-5-CONFIG_I: Configured from console by console");
  }
  function wr() {
    out("Building configuration...\n[OK]");
    CUR.cfg.startup = runText(CUR);
    CUR.cfg.dirty = false;
    bar();
  }
  function getIf(k) {
    const i = CUR.cfg.ifs.get(k);
    if (!i) err("% Invalid input detected at '^' marker.");
    return i;
  }
  function enterIf(k) {
    const c = CUR.cfg;
    let i = c.ifs.get(k);
    if (!i) {
      const sub = /^(G|Te)[\d/]+\.\d+$/.test(k),
        virt = /^(Lo|Po)\d+$/.test(k) || (/^Vlan\d+$/.test(k) && isSw(CUR));
      if (!(virt || (sub && isRt(CUR) && c.ifs.has(k.split(".")[0]))))
        return err("% Invalid input detected at '^' marker.");
      if (/^Vlan\d+$/.test(k) && +k.slice(4) > 4094)
        return err("% Invalid input detected at '^' marker.");
      i = { k, ports: [], phys: false, desc: "", shut: false, ip: null, len: null };
      if (sub) i.dot1q = null;
      c.ifs.set(k, i);
      if (!sub) log(`%LINK-3-UPDOWN: Interface ${longName(k)}, changed state to up`);
      changed();
    }
    const s = S();
    s.mode = "if";
    s.ifk = k;
  }
  function noIf(k) {
    const i = CUR.cfg.ifs.get(k);
    if (!i) return err("% Invalid input detected at '^' marker.");
    if (i.phys) return err("% Physical interfaces cannot be removed.");
    CUR.cfg.ifs.delete(k);
    changed();
  }
  function enterVlan(v) {
    if (v < 1 || v > 4094) return err("% Invalid input detected at '^' marker.");
    if (!CUR.cfg.vlans.has(v)) {
      CUR.cfg.vlans.set(v, vname(v));
      changed();
    }
    const s = S();
    s.mode = "vlan";
    s.vlan = v;
  }
  function noVlan(v) {
    if (v === 1) return err("%Default VLAN 1 may not be deleted.");
    if (!CUR.cfg.vlans.has(v)) return;
    CUR.cfg.vlans.delete(v);
    changed();
  }
  function addRoute(net, mask, via, vrf) {
    vrf = vrf || null;
    const l = m2len(mask);
    if (l < 0 || netOf(net, l) !== net) return err("%Inconsistent address and mask");
    if (vrf && !vrfsOf(CUR).includes(vrf)) return err(`% VRF ${vrf} does not exist`);
    if (
      !CUR.cfg.routes.some(
        (r) => r.net === net && r.len === l && r.via === via && (r.vrf || null) === vrf
      )
    ) {
      CUR.cfg.routes.push({ net, len: l, via, vrf, user: true });
      changed();
    }
  }
  function setVrf(v) {
    const i = I();
    if (v && !vrfsOf(CUR).includes(v)) return err(`% VRF ${v} not configured.`);
    if ((i.vrf || null) === v) return;
    if (i.ip)
      out(
        `% Interface ${longName(i.k)} IPv4 disabled and address(es) removed due to ${v ? "enabling VRF " + v : "disabling VRF " + i.vrf}`
      );
    i.vrf = v;
    i.ip = null;
    i.len = null;
    changed();
  }
  function delRoute(net, mask, via, vrf) {
    vrf = vrf || null;
    const l = m2len(mask),
      n = CUR.cfg.routes.findIndex(
        (r) => r.net === net && r.len === l && r.via === via && (r.vrf || null) === vrf
      );
    if (n < 0) return err("%No matching route to delete");
    CUR.cfg.routes.splice(n, 1);
    changed();
  }
  function setShut(v) {
    const i = I();
    if (i.shut === v) return;
    i.shut = v;
    const n = longName(i.k);
    if (v) {
      log(`%LINK-5-CHANGED: Interface ${n}, changed state to administratively down`);
      if (i.phys)
        log(`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${n}, changed state to down`);
    } else {
      const up = lineUp(CUR, i);
      log(`%LINK-3-UPDOWN: Interface ${n}, changed state to ${up ? "up" : "down"}`);
      if (up && i.phys)
        log(`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${n}, changed state to up`);
    }
    changed();
  }
  function swMode(m) {
    const i = I();
    if (!i.phys) return err("% Invalid input detected at '^' marker.");
    if (i.mode === m) return;
    i.mode = m;
    if (m === "trunk" && i.allowed == null) i.allowed = "all";
    if (m === "access" && i.vlan == null) i.vlan = 1;
    changed();
  }
  function accVlan(v) {
    const i = I();
    if (!i.phys) return err("% Invalid input detected at '^' marker.");
    if (v < 1 || v > 4094) return err("% Invalid input detected at '^' marker.");
    if (!CUR.cfg.vlans.has(v)) {
      out(`% Access VLAN does not exist. Creating vlan ${v}`);
      CUR.cfg.vlans.set(v, vname(v));
    }
    if (i.vlan === v) return;
    i.vlan = v;
    changed();
  }
  function trunkAllowed(op, s) {
    const i = I();
    if (!i.phys) return err("% Invalid input detected at '^' marker.");
    const cur =
        i.allowed == null || i.allowed === "all"
          ? new Set(Array.from({ length: 4094 }, (_, n) => n + 1))
          : new Set(i.allowed),
      x = parseVl(s || "");
    let next;
    if (op === "all") next = "all";
    else if (op === "none") next = new Set();
    else if (op === "set") next = x;
    else {
      next = cur;
      x.forEach((v) => (op === "add" ? next.add(v) : next.delete(v)));
    }
    if (next !== "all" && next.size === 4094) next = "all";
    if (vlText(next) === vlText(i.allowed == null ? "all" : i.allowed)) return;
    i.allowed = next;
    changed();
  }
  function ipAddr(ip, m) {
    const i = I(),
      l = m2len(m);
    if (l < 0 || l > 32) return err(`% Bad mask ${m} for address ${ip}`);
    if (isSw(CUR) && i.phys && i.mode !== "routed")
      return err("% IP addresses may not be configured on L2 links.");
    for (const j of CUR.cfg.ifs.values())
      if (j !== i && j.ip) {
        const ml = Math.min(l, j.len);
        if (inNet(ip, j.ip, ml)) return err(`% ${netOf(ip, l)} overlaps with ${longName(j.k)}`);
      }
    if (i.ip === ip && i.len === l) return;
    i.ip = ip;
    i.len = l;
    changed();
  }

  /* ---- FortiOS handlers */
  const ferr3 = () => err("entry not found in datasource\nCommand fail. Return code -3");
  const ferr61 = (t) => err(`command parse error before '${t}'\nCommand fail. Return code -61`);
  function fedit(name) {
    const k = name.toLowerCase(),
      s = S();
    let i = CUR.cfg.ifs.get(k);
    if (!i) {
      if (!/^[a-z][\w.-]{0,14}$/.test(k)) return ferr61(name);
      out(`new entry '${k}' added`);
      i = {
        k,
        ports: [],
        phys: false,
        type: "vlan",
        desc: "",
        alias: "",
        allow: "",
        shut: false,
        ip: null,
        len: null,
        isNew: true,
      };
    }
    s.stage = Object.assign({}, i);
    s.mode = "fe";
    s.ifk = k;
  }
  function fip(ip, m) {
    const st = S().stage,
      l = m2len(m);
    if (l < 0) return err("invalid netmask\nCommand fail. Return code -15");
    for (const j of CUR.cfg.ifs.values())
      if (j.k !== st.k && j.ip && inNet(ip, j.ip, Math.min(l, j.len)))
        return err(
          `IP address is in same subnet as the others.\nobject set operator error, -54 discard the setting\nCommand fail. Return code -54`
        );
    st.ip = ip;
    st.len = l;
  }
  function fcommit() {
    const s = S(),
      st = s.stage;
    if (!st) return;
    s.stage = null;
    const old = CUR.cfg.ifs.get(st.k);
    const keys = ["shut", "ip", "len", "alias", "desc", "allow", "vlanid", "parent"],
      diff = !old || keys.some((f) => old[f] !== st[f]);
    if (!old) {
      delete st.isNew;
      CUR.cfg.ifs.set(st.k, st);
    } else Object.assign(old, st);
    if (diff) changed();
  }
  function fwLines(i) {
    const L = [`    edit "${i.k}"`, `        set vdom "root"`];
    if (i.ip) L.push(`        set ip ${i.ip} ${len2m(i.len)}`);
    if (i.allow) L.push(`        set allowaccess ${i.allow}`);
    if (i.shut) L.push(`        set status down`);
    L.push(`        set type ${i.type || "physical"}`);
    if (i.desc) L.push(`        set description "${i.desc}"`);
    if (i.alias) L.push(`        set alias "${i.alias}"`);
    if (i.type === "vlan") {
      if (i.parent) L.push(`        set interface "${i.parent}"`);
      if (i.vlanid != null) L.push(`        set vlanid ${i.vlanid}`);
    }
    L.push("    next");
    return L;
  }
  const fwShow = (list) =>
    ["config system interface"].concat(...list.map(fwLines), ["end"]).join("\n");
  function fwFull() {
    const m = (CUR.hw && CUR.hw.model ? CUR.hw.model : "FortiGate")
      .replace(/\s+/g, "")
      .replace("FortiGate", "FG");
    return (
      `#config-version=${m}-7.2.8-FW-build1639:opmode=0:vdom=0\n#simulated from the port mapping, not a real backup\nconfig system global\n    set hostname "${host()}"\nend\n` +
      fwShow(sortedIfs(CUR))
    );
  }
  function fwPhys() {
    const L = ["System physical interface ports:"];
    for (const i of sortedIfs(CUR)) {
      if (i.type === "vlan") continue;
      const up = lineUp(CUR, i);
      L.push(
        `    ==[${i.k}]`,
        `        mode: static`,
        `        ip: ${i.ip ? i.ip + " " + len2m(i.len) : "0.0.0.0 0.0.0.0"}`,
        `        ipv6: ::/0`,
        `        status: ${up ? "up" : "down"}`,
        `        speed: ${up ? (i.t === "sfp+" ? "10000Mbps" : "1000Mbps") + " (Duplex: full)" : "n/a"}`
      );
    }
    return L.join("\n");
  }
  function fwGet(i) {
    const row = (k, v) => k.padEnd(20) + ": " + v;
    return [
      row("name", i.k),
      row("vdom", "root"),
      row("ip", i.ip ? i.ip + " " + len2m(i.len) : "0.0.0.0 0.0.0.0"),
      row("allowaccess", i.allow || ""),
      row("status", i.shut ? "down" : "up"),
      row("type", i.type || "physical"),
      row("alias", i.alias || ""),
      row("description", i.desc || ""),
    ]
      .concat(
        i.type === "vlan" ? [row("interface", i.parent || ""), row("vlanid", i.vlanid ?? 0)] : []
      )
      .join("\n");
  }
  function fwStatus() {
    const m = CUR.hw && CUR.hw.model ? CUR.hw.model : "FortiGate (model not in the drawing)";
    return [
      `Version: ${m.replace(" ", "-")} v7.2.8,build1639,240313 (GA.M)`,
      `Security Level: 1`,
      `Serial-Number: ${("FG" + m.replace(/\D/g, "") + "F" + CUR.name.replace(/\W/g, "").slice(-6)).toUpperCase()}`,
      `Hostname: ${host()}`,
      `Operation Mode: NAT`,
      `Current virtual domain: root`,
      `Virtual domain configuration: ${CUR.site.key.startsWith("DC-") ? "multiple (TRANSPORT, SERVICE)" : "disable"}`,
      `HA mode: ${CUR.twin ? "a-p" : "standalone"}`,
      `Branch point: 1639`,
      `System time: ${new Date().toString().slice(0, 24)}`,
    ].join("\n");
  }

  /* ---- show commands */
  const pad = (s, n) => String(s ?? "").padEnd(n);
  function ifLines(i) {
    const o = CUR,
      L = ["interface " + longName(i.k)];
    if (i.desc) L.push(" description " + i.desc);
    if (i.dot1q != null) L.push(" encapsulation dot1Q " + i.dot1q);
    if (isSw(o) && i.phys) {
      if (i.mode === "routed") L.push(" no switchport");
      else if (i.mode === "trunk") {
        L.push(" switchport mode trunk");
        if (i.allowed != null && i.allowed !== "all")
          L.push(" switchport trunk allowed vlan " + vlText(i.allowed));
      } else {
        if (i.vlan !== 1) L.push(" switchport access vlan " + i.vlan);
        L.push(" switchport mode access");
      }
    }
    if (i.vrf) L.push(" vrf forwarding " + i.vrf);
    if (i.ip) L.push(` ip address ${i.ip} ${len2m(i.len)}`);
    else if (!(isSw(o) && i.phys && i.mode !== "routed")) L.push(" no ip address");
    if (i.shut) L.push(" shutdown");
    return L;
  }
  function runText(o) {
    const prev = CUR;
    CUR = o;
    try {
      if (isFw(o)) return fwFull();
      const c = o.cfg,
        L = [
          "!",
          "! Simulated from the port mapping and the LLD",
          "!",
          "version 17.9",
          "service timestamps debug datetime msec",
          "service timestamps log datetime msec",
          "!",
          "hostname " + c.host,
          "!",
        ];
      if (isSw(o))
        for (const [v, n] of [...c.vlans].sort((a, b) => a[0] - b[0]))
          if (v !== 1) L.push("vlan " + v, " name " + n, "!");
      if (isRt(o))
        for (const v of vrfsOf(o))
          L.push(
            "vrf definition " + v,
            " rd 1:" + v,
            " description " + (VRF[v] || ["VPN " + v])[0],
            " !",
            " address-family ipv4",
            " exit-address-family",
            "!"
          );
      for (const i of sortedIfs(o)) L.push(...ifLines(i), "!");
      for (const r of c.routes)
        L.push(`ip route ${r.vrf ? "vrf " + r.vrf + " " : ""}${r.net} ${len2m(r.len)} ${r.via}`);
      if (c.routes.length) L.push("!");
      L.push(
        "line con 0",
        " logging synchronous",
        "line vty 0 4",
        " transport input ssh",
        "!",
        "end"
      );
      const body = L.join("\n");
      return `Building configuration...\n\nCurrent configuration : ${body.length} bytes\n` + body;
    } finally {
      CUR = prev;
    }
  }
  function runIfText(i) {
    const body = ifLines(i).join("\n");
    return `Building configuration...\n\nCurrent configuration : ${body.length + 4} bytes\n!\n${body}\nend`;
  }
  function ipBrief() {
    const L = [
      pad("Interface", 23) + pad("IP-Address", 16) + "OK? Method " + pad("Status", 22) + "Protocol",
    ];
    for (const i of sortedIfs(CUR)) {
      const [a, p] = brief(CUR, i);
      L.push(
        pad(longName(i.k), 22) +
          " " +
          pad(i.ip || "unassigned", 16) +
          "YES " +
          pad(i.ip ? "NVRAM" : "unset", 7) +
          pad(a, 22) +
          p
      );
    }
    return L.join("\n");
  }
  const media = (i) => (i.t === "sfp" || i.t === "sfp+" ? "1000BaseSX SFP" : "10/100/1000BaseTX");
  function ifStatus() {
    const L = [
      pad("Port", 10) +
        pad("Name", 19) +
        pad("Status", 13) +
        pad("Vlan", 11) +
        pad("Duplex", 7) +
        pad("Speed", 7) +
        "Type",
    ];
    for (const i of sortedIfs(CUR)) {
      if (!i.phys) continue;
      const st = swStatus(CUR, i),
        up = st === "connected";
      L.push(
        pad(shortIf(i.k), 10) +
          pad(i.desc.slice(0, 18), 19) +
          pad(st, 13) +
          pad(i.mode === "trunk" ? "trunk" : i.mode === "routed" ? "routed" : i.vlan, 11) +
          pad(up ? "a-full" : "auto", 7) +
          pad(up ? "a-1000" : "auto", 7) +
          media(i)
      );
    }
    return L.join("\n");
  }
  function ifTrunk() {
    const tr = sortedIfs(CUR).filter((i) => i.phys && i.mode === "trunk" && lineUp(CUR, i));
    if (!tr.length) return "";
    return [
      pad("Port", 12) +
        pad("Mode", 17) +
        pad("Encapsulation", 15) +
        pad("Status", 14) +
        "Native vlan",
    ]
      .concat(
        tr.map(
          (i) =>
            pad(shortIf(i.k), 12) + pad("on", 17) + pad("802.1q", 15) + pad("trunking", 14) + "1"
        ),
        ["", pad("Port", 12) + "Vlans allowed on trunk"],
        tr.map((i) => pad(shortIf(i.k), 12) + vlText(i.allowed ?? "all")),
        ["", pad("Port", 12) + "Vlans allowed and active in management domain"],
        tr.map(
          (i) =>
            pad(shortIf(i.k), 12) +
            (i.allowed == null || i.allowed === "all"
              ? [...CUR.cfg.vlans.keys()]
              : [...i.allowed].filter((v) => CUR.cfg.vlans.has(v))
            )
              .sort((a, b) => a - b)
              .join(",")
        )
      )
      .join("\n");
  }
  function ifDesc() {
    const L = [pad("Interface", 31) + pad("Status", 15) + pad("Protocol", 9) + "Description"];
    for (const i of sortedIfs(CUR)) {
      const [a, p] = brief(CUR, i);
      L.push(
        pad(shortIf(i.k), 31) +
          pad(a === "administratively down" ? "admin down" : a, 15) +
          pad(p, 9) +
          i.desc
      );
    }
    return L.join("\n");
  }
  function ifDetail(i) {
    const [a, p] = brief(CUR, i),
      n = longName(i.k),
      L = [
        `${n} is ${a}, line protocol is ${p}` +
          (isSw(CUR) && i.phys ? ` (${swStatus(CUR, i)})` : ""),
      ];
    L.push(
      "  Hardware is " +
        (i.phys
          ? i.t === "sfp"
            ? "Gigabit Ethernet SFP"
            : "Gigabit Ethernet"
          : /^Vlan/.test(i.k)
            ? "Ethernet SVI"
            : /^Lo/.test(i.k)
              ? "Loopback"
              : i.k.includes(".")
                ? "Gigabit Ethernet (subinterface)"
                : "EtherChannel")
    );
    if (i.desc) L.push("  Description: " + i.desc);
    if (i.ip) L.push(`  Internet address is ${i.ip}/${i.len}`);
    if (i.dot1q != null) L.push(`  Encapsulation 802.1Q Virtual LAN, Vlan ID  ${i.dot1q}.`);
    L.push("  MTU 1500 bytes, BW " + (i.phys ? "1000000" : "8000000") + " Kbit/sec, DLY 10 usec,");
    if (i.phys)
      L.push(
        `  ${p === "up" ? "Full-duplex, 1000Mb/s" : "Auto-duplex, Auto-speed"}, media type is ${media(i)}`
      );
    for (const [m, q] of i.ports) {
      const bits = [
        q.dst && q.dst !== "—" ? "peer " + q.dst + (q.dp && q.dp !== "—" ? " " + q.dp : "") : "",
        q.vlan != null ? "VLAN " + q.vlan : "",
        q.knc ? "KNC " + q.knc : "",
        q.link || "",
        q.st,
      ].filter(Boolean);
      L.push(
        "  Port mapping" + (CUR.twin ? " (" + shortName(m) + ")" : "") + ": " + bits.join(" · ")
      );
    }
    return L.join("\n");
  }
  function vlanBrief() {
    const L = [
      pad("VLAN", 5) + pad("Name", 33) + pad("Status", 10) + "Ports",
      "---- -------------------------------- --------- -------------------------------",
    ];
    for (const [v, n] of [...CUR.cfg.vlans].sort((a, b) => a[0] - b[0])) {
      const ports = sortedIfs(CUR)
        .filter((i) => i.phys && i.mode === "access" && i.vlan === v)
        .map((i) => shortIf(i.k));
      const rows = [];
      for (let k = 0; k < Math.max(1, ports.length); k += 4)
        rows.push(ports.slice(k, k + 4).join(", "));
      L.push(pad(v, 5) + pad(n, 33) + pad("active", 10) + rows[0]);
      for (const r of rows.slice(1)) L.push(" ".repeat(48) + r);
    }
    return L.join("\n");
  }
  const cap = (d) => (d.kind === "router" ? "R I" : d.kind === "usw" ? "R S I" : "S I");
  function cdp() {
    const L = [
      "Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge",
      "                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,",
      "                  D - Remote, C - CVTA, M - Two-port Mac Relay",
      "",
      pad("Device ID", 17) +
        pad("Local Intrfce", 18) +
        pad("Holdtme", 11) +
        pad("Capability", 12) +
        pad("Platform", 10) +
        "Port ID",
    ];
    let n = 0;
    const cdpIf = (k) => k.replace(/^G(?=\d)/, "Gig ").replace(/^Te(?=\d)/, "Ten ");
    for (const i of sortedIfs(CUR)) {
      if (!i.phys || !lineUp(CUR, i)) continue;
      for (const [m, p] of i.ports) {
        const L2 = p._link;
        if (!L2 || L2.backup || p.st !== "Active" || linkDown(L2)) continue;
        const far = (L2.ends || []).find(([x]) => x !== m);
        if (!far) continue;
        const fd = far[0],
          fo = own(fd);
        if (fd.synth || fd.kind === "fw" || !fo.cfg || own(fd) === CUR) continue;
        const fk = ikey(fo, far[1].p) || far[1].p;
        L.push(
          pad(fo.cfg.host.slice(0, 16), 17) +
            pad(cdpIf(i.k), 18) +
            pad(120 + ((n * 7) % 50), 11) +
            pad(cap(fd), 12) +
            pad(String((fd.hw && fd.hw.model) || "").slice(0, 9), 10) +
            cdpIf(fk)
        );
        n++;
      }
    }
    L.push("", "Total cdp entries displayed : " + n);
    return L.join("\n");
  }
  function showVrf() {
    const L = [
      "  " + pad("Name", 33) + pad("Default RD", 22) + pad("Protocols", 12) + "Interfaces",
    ];
    for (const v of vrfsOf(CUR)) {
      const ifs = sortedIfs(CUR)
        .filter((i) => i.vrf === v)
        .map((i) => shortIf(i.k));
      L.push("  " + pad(v, 33) + pad("1:" + v, 22) + pad("ipv4", 12) + (ifs[0] || ""));
      for (const x of ifs.slice(1)) L.push(" ".repeat(69) + x);
    }
    return L.join("\n");
  }
  function ipRoute(vrf) {
    const c = CUR.cfg,
      ups = sortedIfs(CUR).filter(
        (i) => i.ip && lineUp(CUR, i) && (!isRt(CUR) || (i.vrf || null) === vrf)
      );
    const conn = ups.map((i) => ({ net: netOf(i.ip, i.len), len: i.len, i }));
    const ok = (r) => conn.some((x) => inNet(r.via, x.net, x.len));
    const st = c.routes.filter((r) => (r.vrf || null) === vrf).filter(ok),
      def = st.filter((r) => r.len === 0),
      rest = st.filter((r) => r.len > 0);
    const L = [
      "Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP",
      "       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area",
      "       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2",
      "       E1 - OSPF external type 1, E2 - OSPF external type 2, m - OMP",
      "       * - candidate default",
      "",
      def.length
        ? `Gateway of last resort is ${def[0].via} to network 0.0.0.0`
        : "Gateway of last resort is not set",
      "",
    ];
    def.forEach((r, k) =>
      L.push(
        k ? " ".repeat(19) + `[1/0] via ${r.via}` : pad("S*", 9) + `0.0.0.0/0 [1/0] via ${r.via}`
      )
    );
    const rows = [];
    for (const r of rest)
      rows.push([ip2n(r.net), r.len, pad("S", 9) + `${r.net}/${r.len} [1/0] via ${r.via}`]);
    for (const x of conn) {
      if (x.len < 32)
        rows.push([
          ip2n(x.net),
          x.len,
          pad("C", 9) + `${x.net}/${x.len} is directly connected, ${longName(x.i.k)}`,
        ]);
      rows.push([
        ip2n(x.i.ip),
        32,
        pad("L", 9) + `${x.i.ip}/32 is directly connected, ${longName(x.i.k)}`,
      ]);
    }
    rows.sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach((r) => L.push(r[2]));
    if (vrf) L.splice(0, 0, "Routing Table: " + vrf);
    out(L.join("\n"));
    if (isRt(CUR) && !vrf)
      note(
        "(sim) This is VPN 0, the transport table. User routes are in VRF 1: show ip route vrf 1. Management is in VRF 500."
      );
    note(
      isRt(CUR)
        ? "(sim) Connected and static routes only. OMP routes from the other sites are not simulated."
        : "(sim) Connected and static routes only. OSPF routes are not simulated."
    );
  }
  function version() {
    const m = CUR.hw && CUR.hw.model ? CUR.hw.model : "Catalyst (model not in the drawing)",
      n = sortedIfs(CUR).filter((i) => i.phys).length;
    return [
      `Cisco IOS XE Software, Version 17.09.04a${isRt(CUR) ? " (SD-WAN controller mode)" : ""}`,
      `Cisco IOS Software [Cupertino], ${m.split(" ")[0]} Software, Version 17.9.4a, RELEASE SOFTWARE (fc5)`,
      "Technical Support: http://www.cisco.com/techsupport",
      "",
      `${host()} uptime is 41 weeks, 3 days, 7 hours, 12 minutes`,
      `System image file is "flash:packages.conf"`,
      "",
      `cisco ${m} processor with 1409024K/6147K bytes of memory.`,
      `${n} Gigabit Ethernet interfaces`,
      `${CUR.twin ? "Switch stack / HA pair with " + CUR.twin.name : "Standalone"}`,
      "Configuration register is 0x102",
      "",
      "(sim) Software version is illustrative. Hardware comes from the drawing and the LLD.",
    ].join("\n");
  }

  /* ---- ping and traceroute: real PDUs through the packet simulator's engine, from this device
     and in this table, so the console, the simulator and the chart give one answer */
  function table(vrf) {
    const n = PKT.ensure().nodes.get(NETMODEL.nid(CUR));
    if (!n) return null;
    if (isFw(CUR)) return { n, vrf: null };
    const v = vrf || "0";
    return { n, vrf: v, missing: !n.rib.has(v) };
  }
  const vdomFor = (n, ip) => PKT.vrfFor(n.id, ip);
  function showPath(R) {
    if (PKT.isOpen()) return;
    clearHL();
    setDim(true);
    for (const x of R.hops)
      for (const s of x.l2 || []) {
        const L = links.find((L) => !L.backup && ((L.a === s.d && L.b === s.to) || (L.a === s.to && L.b === s.d)));
        if (L) hlCurve(L.curve, GRN, L.inter);
      }
    const e = R.hops.length && R.hops[R.hops.length - 1].endHost;
    const c = e && e.conns.find((c) => c.port.st === "Active");
    if (c && e.pos) hlCurve(hostCurve(e, c.dev, c.port), GRN, false);
  }
  function after(ip, vrf, r) {
    const R = PT.trace({ from: { kind: "dev", dev: CUR }, dst: ip, vrf });
    if (r.ok) {
      showPath(R);
      note("(sim) Path: " + R.hops.map((x) => x.name).filter((v, k, a) => a.indexOf(v) === k).join(" → "));
    } else note("(sim) " + (r.why || R.why));
  }
  function ping(ip, vrf) {
    const t = table(vrf);
    if (!t) return err("% This device is not in the simulated network");
    if (t.missing) return err(`% VRF ${vrf} does not exist or has no address`);
    const r = NetEngine.ping(PKT.net(), t.n.id, ip, { count: 5, vrf: t.vrf }),
      ok = r.filter((x) => x.ok),
      ms = ok.map((x) => x.ms);
    out(
      `Type escape sequence to abort.\nSending 5, 100-byte ICMP Echos to ${ip}, timeout is 2 seconds:\n${r.map((x) => (x.ok ? "!" : x.type && x.type !== "reply" ? "U" : ".")).join("")}\nSuccess rate is ${ok.length * 20} percent (${ok.length}/5)` +
        (ok.length ? `, round-trip min/avg/max = ${Math.min(...ms)}/${Math.round(ms.reduce((a, b) => a + b, 0) / ms.length)}/${Math.max(...ms)} ms` : "")
    );
    after(ip, t.vrf, ok[0] || r[0]);
  }
  function fping(ip) {
    const t = table();
    if (!t) return err("This unit is not in the simulated network");
    const v = vdomFor(t.n, ip);
    const r = NetEngine.ping(PKT.net(), t.n.id, ip, { count: 5, vrf: v }),
      ok = r.filter((x) => x.ok);
    out(
      [
        `PING ${ip} (${ip}): 56 data bytes`,
        ...ok.map((x, k) => `64 bytes from ${ip}: icmp_seq=${k} ttl=${x.ttl} time=${x.ms}.0 ms`),
        "",
        `--- ${ip} ping statistics ---`,
        `5 packets transmitted, ${ok.length} packets received, ${100 - ok.length * 20}% packet loss`,
      ].join("\n")
    );
    note(`(sim) Sent from VDOM ${v}`);
    after(ip, v, ok[0] || r[0]);
  }
  function trace(ip, vrf) {
    const t = table(vrf),
      fw = isFw(CUR);
    if (!t) return err("% This device is not in the simulated network");
    if (t.missing) return err(`% VRF ${vrf} does not exist or has no address`);
    const v = fw ? vdomFor(t.n, ip) : t.vrf;
    const r = NetEngine.traceroute(PKT.net(), t.n.id, ip, { vrf: v });
    out(
      fw
        ? `traceroute to ${ip} (${ip}), 32 hops max, 3 probe packets per hop, 72 byte packets`
        : `Type escape sequence to abort.\nTracing the route to ${ip}\nVRF info: (vrf in name/id, vrf out name/id)`
    );
    for (const x of r.hops) out(x.ip ? ` ${x.ttl}  ${x.ip}  ${x.ms} msec ${x.ms} msec ${x.ms} msec` : ` ${x.ttl}  *  *  *`);
    after(ip, v, r);
  }

  /* ---- after every change */
  function changed() {
    STATE.n++;
    STATE.devs.add(CUR.name);
    CUR.cfg.dirty = true;
    const before = LAST;
    if (failState) runFailure(failState.D);
    else apply();
    impact(before, LAST);
    pushDevice(CUR);
  }
  function impact(A, B) {
    if (!A || !B) return;
    const names = (a) =>
      a
        .slice(0, 4)
        .map((x) => x.name)
        .join(", ") + (a.length > 4 ? ` and ${a.length - 4} more` : "");
    for (const L of links)
      if (!L.backup && !A.ld.has(L) && B.ld.has(L))
        note(`(sim) Link down: ${L.a.name} ${L.pa} ↔ ${L.b.name} ${L.pb || ""}`);
    for (const L of links)
      if (!L.backup && A.ld.has(L) && !B.ld.has(L))
        note(`(sim) Link back up: ${L.a.name} ${L.pa} ↔ ${L.b.name} ${L.pb || ""}`);
    const dl = netDevs().filter((d) => !d.ghost && A.R.has(d) && !B.R.has(d)),
      db = netDevs().filter((d) => !d.ghost && !A.R.has(d) && B.R.has(d));
    if (dl.length) note(`(sim) Cut off from the network: ${names(dl)}`);
    if (db.length) note(`(sim) Reachable again: ${names(db)}`);
    const lost = eps.filter((e) => A.hostsUp.has(e) && !B.hostsUp.has(e)),
      back = eps.filter((e) => !A.hostsUp.has(e) && B.hostsUp.has(e));
    if (lost.length)
      note(
        `(sim) ${lost.length} host${lost.length > 1 ? "s" : ""} lost ${lost.length > 1 ? "their" : "its"} path: ${names(lost)}`
      );
    if (back.length)
      note(`(sim) ${back.length} host${back.length > 1 ? "s are" : " is"} back: ${names(back)}`);
  }
  function refreshPanel() {
    if (
      failState ||
      !current ||
      !current.net ||
      own(current) !== CUR ||
      !panel.classList.contains("open")
    )
      return;
    const st = pbody.scrollTop;
    renderDevice(current);
    pbody.scrollTop = st;
  }
  function bar() {
    if (!T) return;
    const more = localAll(),
      n = SIMOV ? (SIMOV.changes || []).length + more : STATE.n;
    if (!n) {
      T.bar.hidden = true;
      return;
    }
    const imp = (SIMOV && SIMOV.impact) || {};
    const c = (a) => (a || []).length;
    const pl = (x, w) => `${x} ${w}${x === 1 ? "" : "s"}`;
    const nd = new Set([...(SIMOV ? SIMOV.changes || [] : []).map((x) => x.device), ...LOCAL.keys()]).size;
    T.txt.textContent =
      `${pl(n, "change")} on ${pl(nd, "device")} · ${pl(c(imp.devices_lost), "device")} cut off · ` +
      `${pl(c(imp.hosts_lost), "host")} unreachable · ${pl(c(imp.links_lost), "link")} down` +
      (c(imp.sites_lost) ? ` · ${pl(c(imp.sites_lost), "site")} offline` : "") +
      (more ? ". What a route or a VLAN change does shows in the Packet simulator" : "");
    T.bar.hidden = false;
    place();
  }

  /* ---------------------------------------------------------------- the change set
     It lives in this browser tab and nowhere else. ROWS is the whole record of the simulation:
     every evaluation sends it, the server answers with the overlay and the impact and keeps
     nothing, so a reload, a new tab or another browser starts from the live design. The console
     still keeps its own model of each config (that is what show running-config prints), and the
     answer carries the effective state of every interface the set touches, so the model is
     rebuilt from the change set itself. */
  let pushSeq = 0,
    AUTOOPEN = true,
    SIMVIEW = false;
  let ROWS = SIMSTORE.rows();

  async function simFetch(url, body) {
    const r = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    if (r.status === 401) {
      location.href = "/?next=3d";
      throw new Error("Login required");
    }
    let j = null;
    try {
      j = await r.json();
    } catch (e) {}
    if (!r.ok) throw new Error((j && j.detail) || r.statusText || "request failed");
    return j;
  }

  /* every interface setting of one device that differs from the port mapping */
  function overridesOf(o) {
    const base = build(o),
      out = {},
      shut = (x) => (x && x.shut ? "1" : "0"),
      ipOf = (x) => (x && x.ip ? x.ip + "/" + x.len : ""),
      vlOf = (x) => (x == null || x === "all" ? "all" : [...x].sort((a, b) => a - b).join(","));
    const keys = new Set([...o.cfg.ifs.keys(), ...base.ifs.keys()]);
    for (const k of keys) {
      const i = o.cfg.ifs.get(k),
        j = base.ifs.get(k),
        ops = {};
      if (shut(i) !== shut(j)) ops.shut = shut(i);
      if (isSw(o)) {
        const m1 = (i && i.mode) || "",
          m2 = (j && j.mode) || "";
        if (m1 !== m2) ops.mode = m1 || "access";
        if (m1 === "access" && m2 === "access" && i.vlan !== j.vlan) ops.vlan = String(i.vlan);
        if (m1 === "trunk" || m2 === "trunk") {
          const a = m1 === "trunk" ? vlOf(i.allowed) : "all",
            b = m2 === "trunk" ? vlOf(j.allowed) : "all";
          if (a !== b) ops.allowed = a;
        }
      }
      if (ipOf(i) !== ipOf(j)) ops.ip = ipOf(i);
      if (((i && i.desc) || "") !== ((j && j.desc) || "")) ops.desc = (i && i.desc) || "";
      if (Object.keys(ops).length) out[k] = ops;
    }
    return out;
  }

  /* What the server does not know about: routes, the VLAN list, the host name, the VRF and the tag
     of an interface. They are kept here beside the change set, or the next answer of the server,
     which rebuilds every model, would quietly put a removed route back. */
  const LOCAL = new Map(Object.entries(SIMSTORE.extra()));
  const ifX = (i) => ({ vrf: i.vrf == null ? null : i.vrf, dot1q: i.dot1q == null ? null : i.dot1q });
  function keepLocal(o) {
    const base = build(o),
      c = o.cfg,
      x = {},
      J = JSON.stringify,
      ifs = {};
    if (J(c.routes) !== J(base.routes)) x.routes = c.routes.map((r) => ({ ...r }));
    if (J([...c.vlans]) !== J([...base.vlans])) x.vlans = [...c.vlans];
    if (c.host !== base.host) x.host = c.host;
    for (const [k, i] of c.ifs) {
      const b = base.ifs.get(k);
      if (J(ifX(i)) !== J(b ? ifX(b) : ifX({}))) ifs[k] = ifX(i);
    }
    if (Object.keys(ifs).length) x.ifs = ifs;
    if (Object.keys(x).length) LOCAL.set(o.name, x);
    else LOCAL.delete(o.name);
    SIMSTORE.putExtra(Object.fromEntries(LOCAL));
  }
  function applyLocal(o) {
    const x = LOCAL.get(o.name);
    if (!x) return;
    if (x.routes) o.cfg.routes = x.routes.map((r) => ({ ...r }));
    if (x.vlans) o.cfg.vlans = new Map(x.vlans);
    if (x.host) o.cfg.host = x.host;
    for (const k in x.ifs || {}) {
      const i = o.cfg.ifs.get(k);
      if (i) Object.assign(i, x.ifs[k]);
    }
    o.cfg.dirty = true;
  }
  /* a removed or an added route is one change, and so is a VLAN */
  function localCount(name) {
    const x = LOCAL.get(name),
      o = devs[name];
    if (!x || !o) return 0;
    const b = build(o),
      diff = (p, q) => {
        const P = new Set(p.map((r) => JSON.stringify(r))),
          Q = new Set(q.map((r) => JSON.stringify(r)));
        return [...P].filter((r) => !Q.has(r)).length + [...Q].filter((r) => !P.has(r)).length;
      };
    return (x.routes ? diff(x.routes, b.routes) : 0) + (x.vlans ? diff(x.vlans, [...b.vlans]) : 0) + (x.host ? 1 : 0) + Object.keys(x.ifs || {}).length;
  }
  const localAll = () => [...LOCAL.keys()].reduce((n, k) => n + localCount(k), 0);

  /* one device's share of the change set, replacing what it had: the value each op replaces is
     carried over so the report can still say what the last command alone did */
  function setDeviceRows(device, ifaces) {
    const had = new Map();
    for (const r of ROWS) if (r.device === device) had.set(r.iface + "|" + r.op, r.value);
    const out = ROWS.filter((r) => r.device !== device);
    for (const iface in ifaces || {})
      for (const op in ifaces[iface]) {
        const k = iface + "|" + op;
        out.push(SIMSTORE.row(device, iface, op, String(ifaces[iface][op]), had.has(k) ? had.get(k) : null));
      }
    ROWS = out;
    SIMSTORE.put(ROWS);
  }

  /* ask the server what this change set does. It stores nothing: the answer is the only copy. */
  async function evaluate() {
    SIMSTORE.put(ROWS);
    try {
      const p = await simFetch("/api/sim/evaluate", { changes: ROWS });
      setSim(p);
      return p;
    } catch (e) {
      note("(sim) The change set could not be evaluated: " + e.message);
      bar();
      return null;
    }
  }

  async function pushDevice(o) {
    if (!o || !o.cfg) return;
    const seq = ++pushSeq;
    let ifaces;
    try {
      ifaces = overridesOf(o);
    } catch (e) {
      return;
    }
    setDeviceRows(o.name, ifaces);
    keepLocal(o);
    if (seq !== pushSeq) return;
    const p = await evaluate();
    if (!p || seq !== pushSeq) return;
    if (!SIMVIEW && AUTOOPEN) {
      AUTOOPEN = false;
      renderImpact();
    }
  }

  function setSim(p) {
    if (!p) return;
    const ls = {};
    for (const L of links) ls[lkey(L)] = null;
    SIMOV = {
      rev: p.rev,
      changes: p.changes || [],
      impact: p.impact || {},
      last: p.last || null,
      devices: new Set(p.devices || []),
      hosts: new Set(p.hosts || []),
      gainedHosts: new Set(p.gained_hosts || []),
      sites: new Set(p.sites || []),
      links: new Set((p.links || []).map((x) => x.join("|"))),
      linkStates: p.link_states || {},
      ports: p.ports || {},
    };
    syncModels(p);
    apply();
    if (typeof MAP !== "undefined" && MAP && MAP.refresh) MAP.refresh();
    if (SIMVIEW) renderImpact();
    bar();
  }

  function syncModels(p) {
    const ports = (p && p.ports) || {};
    /* the server answers with the whole port as the spreadsheet has it: only the settings somebody
       changed are news here */
    const did = new Set((p.changes || []).map((c) => c.device + "|" + c.iface + "|" + c.op));
    for (const o of owners) {
      const sess = o.cfg ? o.cfg.sess : null;
      o.cfg = build(o);
      o.cfg.startup = runText(o);
      if (sess) o.cfg.sess = sess;
      const ov = ports[o.name] || {};
      for (const k in ov) {
        let i = o.cfg.ifs.get(k);
        if (!i) {
          i = { k, ports: [], phys: false, desc: "", shut: false, ip: null, len: null };
          if (isSw(o)) i.mode = ov[k].mode || "access";
          if (isFw(o)) Object.assign(i, { type: "vlan", allow: "", alias: "" });
          o.cfg.ifs.set(k, i);
        }
        const s = ov[k];
        i.shut = s.admin === "down";
        const ch = (op) => did.has(o.name + "|" + k + "|" + op);
        if (s.mode && ch("mode")) i.mode = s.mode;
        if (s.vlan != null && (ch("vlan") || (ch("mode") && s.mode === "access"))) {
          i.vlan = s.vlan;
          // IOS creates the VLAN of an access port that names one it does not have
          if (!o.cfg.vlans.has(+s.vlan)) o.cfg.vlans.set(+s.vlan, vname(+s.vlan));
        }
        if (ch("allowed") || (ch("mode") && s.mode === "trunk")) i.allowed = s.allowed ? new Set(s.allowed) : "all";
        if (s.ip !== undefined) {
          const bits = String(s.ip || "").split("/");
          i.ip = bits[0] || null;
          i.len = bits[1] ? +bits[1] : null;
        }
        if (s.desc !== undefined) i.desc = s.desc;
      }
      o.cfg.dirty = Object.keys(ov).length > 0;
      applyLocal(o);
      const s2 = o.cfg.sess;
      if (s2 && s2.ifk && !o.cfg.ifs.has(s2.ifk)) s2.ifk = null;
    }
    STATE.n = (p.changes || []).length + localAll();
    STATE.devs = new Set([...(p.changes || []).map((c) => c.device), ...LOCAL.keys()]);
  }

  /* a tab that arrives from another view still holds its change set; a fresh tab holds none */
  async function loadSim() {
    if (!ROWS.length && !LOCAL.size) return;
    await evaluate();
  }

  async function reset() {
    ROWS = [];
    LOCAL.clear();
    SIMSTORE.clear();
    const wasView = SIMVIEW;
    SIMVIEW = false;
    await evaluate();
    if (wasView) closePanel();
    note("(sim) Change set reverted. Every view is back to the live network.");
  }

  async function revertDevice(name) {
    ROWS = ROWS.filter((r) => r.device !== name);
    LOCAL.delete(name);
    SIMSTORE.put(ROWS);
    SIMSTORE.putExtra(Object.fromEntries(LOCAL));
    await evaluate();
    note(`(sim) ${name} is back to the live configuration.`);
  }

  /* the report is rendered from the change set in this tab: the browser sends it, the server
     answers with the page, and nothing is left behind on either side */
  async function printReport() {
    if (!ROWS.length) {
      note(LOCAL.size ? "(sim) The report covers interface settings, and none was changed. Routes and VLANs are not in it." : "(sim) There is no change set to report.");
      return;
    }
    try {
      const r = await fetch("/api/sim/report", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changes: ROWS }),
      });
      if (!r.ok) {
        let m = r.statusText;
        try {
          m = (await r.json()).detail || m;
        } catch (e) {}
        throw new Error(m);
      }
      const page = await r.text();
      const w = window.open("", "_blank");
      if (!w) {
        note("(sim) Allow pop-ups for this site to open the report.");
        return;
      }
      w.document.open();
      w.document.write(page);
      w.document.close();
    } catch (e) {
      note("(sim) Could not build the report: " + e.message);
    }
  }

  /* what the change set did, in one plain paragraph before the tiles: the panel opens with the
     answer, not with the numbers */
  function leadText(imp, ch) {
    const D = imp.devices_lost || [],
      H = imp.hosts_lost || [],
      LK = imp.links_lost || [],
      S = imp.sites_lost || [],
      pl = (x, w) => `${x} ${w}${x === 1 ? "" : "s"}`;
    if (!ch.length) return "Nothing is simulated. The network is the live design.";
    const out = [];
    if (S.length)
      out.push(
        `${S.map((s) => s.name).join(", ")} is isolated: ${pl(S.reduce((n, s) => n + s.devices, 0), "device", "devices")} there are cut off and ${pl(S.reduce((n, s) => n + s.hosts_down, 0), "host", "hosts")} lose their path.`
      );
    else if (D.length)
      out.push(
        `Cut off from the core: ${D.slice(0, 3)
          .map((d) => d.name)
          .join(", ")}${D.length > 3 ? ` and ${D.length - 3} more` : ""}.`
      );
    if (LK.length) out.push(`${pl(LK.length, "link", "links")} down.`);
    if (H.length) out.push(`${pl(H.length, "host", "hosts")} unreachable.`);
    if (!S.length && !D.length && !LK.length && !H.length) out.push("Nothing loses the network.");
    const withPlan = (imp.plans || []).filter((p) => (p.steps || []).length);
    if (withPlan.length)
      out.push(
        withPlan.length === 1
          ? "One isolated device has a cable plan below."
          : `${withPlan.length} isolated devices have a cable plan below.`
      );
    out.push("Nothing was sent to a device.");
    return out.join(" ");
  }

  /* ---------------------------------------------------------------- the impact report */
  function renderImpact() {
    if (!SIMOV) return;
    SIMVIEW = true;
    const imp = SIMOV.impact || {};
    const ch = SIMOV.changes || [];
    const list = (a, k) => (a || []).map((x) => x[k || "name"]);
    const D = imp.devices_lost || [],
      H = imp.hosts_lost || [],
      LK = imp.links_lost || [],
      S = imp.sites_lost || [],
      GD = imp.devices_gained || [],
      GH = imp.hosts_gained || [],
      GL = imp.links_gained || [],
      GS = imp.sites_gained || [];
    const pl = (x, w) => `${x} ${w}${x === 1 ? "" : "s"}`;
    panel.style.setProperty("--pc", "var(--bk)");
    panel.classList.add("open");
    current = null;
    const last = SIMOV.last;
    const delta = (m) => {
      const out = [];
      if (!m) return out;
      const c = (k) => (m[k] || []).length;
      if (c("devices_lost")) out.push(`<span class="dl">${pl(c("devices_lost"), "device")} cut off</span>`);
      if (c("hosts_lost")) out.push(`<span class="dl">${pl(c("hosts_lost"), "host")} unreachable</span>`);
      if (c("links_lost")) out.push(`<span class="dl">${pl(c("links_lost"), "link")} down</span>`);
      if (c("sites_lost")) out.push(`<span class="dl">${pl(c("sites_lost"), "site")} offline</span>`);
      if (c("devices_gained")) out.push(`<span class="gn">${pl(c("devices_gained"), "device")} back</span>`);
      if (c("hosts_gained")) out.push(`<span class="gn">${pl(c("hosts_gained"), "host")} reachable again</span>`);
      if (c("links_gained")) out.push(`<span class="gn">${pl(c("links_gained"), "link")} restored</span>`);
      if (c("sites_gained")) out.push(`<span class="gn">${pl(c("sites_gained"), "site")} online again</span>`);
      return out;
    };
    const tiles = (rows) =>
      `<div class="simstats">${rows
        .map(([v, l, c]) => `<div class="simstat" style="--c:${c}"><b>${v}</b><span>${l}</span></div>`)
        .join("")}</div>`;
    const sec = (t, b) => `<div class="sec"><h4>${t}</h4>${b}</div>`;
    const names = (arr, empty) =>
      arr.length
        ? `<ul class="simnames">${arr
            .slice(0, 60)
            .map((x) => `<li>${esc(x)}</li>`)
            .join("")}${arr.length > 60 ? `<li class="muted">and ${arr.length - 60} more</li>` : ""}</ul>`
        : `<p class="muted small">${empty}</p>`;

    phead.innerHTML = `<button id="px" type="button" aria-label="Close inspector">×</button>
      <div class="kind">Simulated change set</div>
      <h3>What this change does</h3>
      <div class="simflag"><i></i>Simulated · not a live alarm · nothing was sent to a device</div>`;

    const devRows = D.length
      ? `<div class="simlist">${D.map(
          (d) => `<div class="simrow"><b>${esc(d.name)}</b><span class="muted">${esc(d.site_name)}</span><em>${esc(d.why || "")}</em></div>`
        ).join("")}</div>`
      : `<p class="muted small">No device loses the network.</p>`;
    const linkRows = LK.length
      ? `<div class="simlist">${LK.map(
          (l) => `<div class="simrow"><b>${esc(l.a)} ${esc(l.ap)}</b> <span class="arrow">↔</span> <b>${esc(l.b)} ${esc(l.bp)}</b><em>${esc(l.label || l.role || "")}${l.why ? " · " + esc(l.why) : ""}</em></div>`
        ).join("")}</div>`
      : `<p class="muted small">No link goes down.</p>`;
    const siteRows = S.length
      ? `<div class="simlist">${S.map(
          (s) => `<div class="simrow"><b>${esc(s.name)}</b><em>${s.up} of ${s.devices} devices still up · ${s.hosts_down} of ${s.hosts} hosts down</em></div>`
        ).join("")}</div>`
      : `<p class="muted small">No site loses all its devices.</p>`;
    const plans = (imp.plans || []).length
      ? (imp.plans || []).map((p) => planHtml(p)).join("")
      : `<p class="muted small">No device is isolated, so no cable plan is needed.</p>`;
    const changeRows = ch.length
      ? `<div class="simlist">${ch
          .map(
            (c) => `<div class="simrow"><b>${esc(c.device)}</b> <span class="mono">${esc(c.iface)}</span> <em>${esc(c.label)}</em></div>`
          ).join("")}</div>`
      : `<p class="muted small">No change.</p>`;
    const devBtns = [...new Set(ch.map((c) => c.device))]
      .map((n) => `<button type="button" class="chip" data-simrevert="${esc(n)}">Revert ${esc(n)}</button>`)
      .join("");

    pbody.innerHTML =
      `<p class="simlead">${esc(leadText(imp, ch))}</p>` +
      sec(
        "Net effect against the live network",
        tiles([
          [D.length, "devices cut off", "var(--fw)"],
          [H.length, "hosts unreachable", "var(--fw)"],
          [LK.length, "links down", "var(--bk)"],
          [S.length, "sites offline", "var(--bk)"],
        ]) +
          tiles([
            [GD.length, "devices back", "var(--ok)"],
            [GH.length, "hosts reachable", "var(--ok)"],
            [GL.length, "links restored", "var(--ok)"],
            [GS.length, "sites back", "var(--ok)"],
          ])
      ) +
      (last
        ? sec(
            "Your last change",
            `<div class="simlast"><b>${esc(last.label)}</b> on <span class="mono">${esc(last.device)} ${esc(last.iface)}</span>
              <div class="simdelta">${delta(last.impact).join("") || '<span class="muted">no change to the network state</span>'}</div></div>`
          )
        : "") +
      sec(`What you changed (${ch.length})`, changeRows + `<div class="simbtns">${devBtns}</div>`) +
      sec("Cut off from the network", devRows) +
      sec(`Hosts unreachable (${H.length})`, names(list(H), "No host loses its path.")) +
      sec(`Links down (${LK.length})`, linkRows) +
      sec("Sites offline", siteRows) +
      sec("Gained", names(list(GD).concat(list(GH)), "Nothing comes back: the live network has no outage for this change to cancel.")) +
      sec("Cable plan for the isolated devices", plans) +
      `<div class="simbtns end"><button type="button" class="chip" data-simrevert="">Revert the whole change set</button>
        <button type="button" class="chip" data-simprint="1">Print the change report</button></div>`;
    pbody.scrollTop = 0;
  }

  function planHtml(p) {
    const steps = p.steps || [],
      spare = p.no_spare || [];
    const head = `<div class="simplan"><h5>${esc(p.device)} <span class="muted">${esc(p.site_name)}</span></h5>`;
    const body = steps.length
      ? `<table class="simtable"><tr><th>Move</th><th>To</th><th>Cable</th><th>KNC</th></tr>${steps
          .map(
            (s) => `<tr><td>${esc(s.from_port)}</td><td>${esc(s.to_dev)} <span class="mono">${esc(s.to_port)}</span></td><td>${esc(s.label || "")}</td><td>${esc(s.knc || "")}</td></tr>`
          ).join("")}</table>`
      : `<p class="muted small">No backup port at this site: no cable can be moved, so the site stays down until the change is reverted.</p>`;
    const sp = spare.length
      ? `<div class="muted small">${spare.length} cable${spare.length === 1 ? "" : "s"} with no backup port: ${spare
          .map((x) => `${esc(x.port)} → ${esc(x.peer)}`)
          .join(", ")}</div>`
      : "";
    const notes = (p.notes || []).map((n) => `<div class="muted small">${esc(n)}</div>`).join("");
    return `${head}${body}${sp}${notes}</div>`;
  }

  /* ---- terminal window */
  function ui() {
    if (T) return T;
    document.body.insertAdjacentHTML(
      "beforeend",
      `<section id="term" role="dialog" aria-label="Device console" hidden>
<header><b id="tmTitle"></b><span id="tmSub"></span><button type="button" id="tmCopy">Copy config</button><button type="button" id="tmClose" aria-label="Close console">×</button></header>
<pre id="tmOut" aria-live="polite"></pre>
<div id="tmLine"><label id="tmPr" for="tmIn"></label><input id="tmIn" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send" aria-label="Command"><button type="button" class="tmk" data-k="Tab" title="Complete the word">Tab</button><button type="button" class="tmk" data-k="?" title="List the commands that fit here">?</button></div>
<div id="tmHelp"></div></section>
<div id="simbar" role="status" hidden><b>Simulated</b><span id="sbTxt"></span><button type="button" id="sbImpact">Impact report</button><button type="button" id="sbPrint">Print</button><button type="button" id="sbReset">Revert all</button></div>`
    );
    T = {
      box: $("#term"),
      out: $("#tmOut"),
      inp: $("#tmIn"),
      pr: $("#tmPr"),
      title: $("#tmTitle"),
      sub: $("#tmSub"),
      help: $("#tmHelp"),
      bar: $("#simbar"),
      txt: $("#sbTxt"),
    };
    $("#tmClose").addEventListener("click", close);
    $("#sbReset").addEventListener("click", reset);
    $("#sbImpact").addEventListener("click", renderImpact);
    $("#sbPrint").addEventListener("click", printReport);
    $("#tmCopy").addEventListener("click", (ev) => {
      const b = ev.currentTarget,
        txt = runText(CUR);
      const fallback = () => {
        const ta = document.createElement("textarea");
        ta.value = txt;
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try {
          ok = document.execCommand("copy");
        } catch (e) {}
        ta.remove();
        b.textContent = ok ? "Copied" : "Copy failed";
      };
      (navigator.clipboard
        ? navigator.clipboard.writeText(txt).then(() => {
            b.textContent = "Copied";
          }, fallback)
        : Promise.resolve(fallback())
      ).then(() =>
        setTimeout(() => {
          b.textContent = "Copy config";
        }, 1400)
      );
    });
    T.out.addEventListener("mouseup", () => {
      if (!String(getSelection())) T.inp.focus();
    });
    T.inp.addEventListener("keydown", key);
    T.box.querySelectorAll(".tmk").forEach((b) => {
      b.addEventListener("pointerdown", (ev) => ev.preventDefault());
      b.addEventListener("click", () => {
        key({ key: b.dataset.k, preventDefault() {} });
        T.inp.focus();
      });
    });
    new MutationObserver(place).observe(panel, { attributes: true, attributeFilter: ["class"] });
    addEventListener("resize", place);
    panel.addEventListener("click", (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      if (b.dataset.simrevert !== undefined) {
        const n = b.dataset.simrevert;
        return n ? revertDevice(n) : reset();
      }
      if (b.dataset.simprint) return printReport();
      if (b.dataset.simopen) return renderImpact();
    });
    return T;
  }
  ui();
  function place() {
    if (!T) return;
    T.bar.style.left =
      innerWidth > 860 && panel.classList.contains("open") ? "calc(50% - 223px)" : "";
    if (T.box.hidden) return;
    if (innerWidth <= 860) {
      T.box.style.left = T.box.style.right = "";
      return;
    }
    const r = panel.classList.contains("open") ? 462 : 16;
    T.box.style.right = r + "px";
    T.box.style.left = Math.max(96, innerWidth - r - 780) + "px"; // clear of the navigation
  }
  function setPrompt() {
    T.pr.textContent = promptText() + (isFw(CUR) ? "" : " ");
  }
  function key(ev) {
    const s = S(),
      v = T.inp.value;
    if (ev.key === "Enter") {
      ev.preventDefault();
      T.inp.value = "";
      out(promptText() + (isFw(CUR) ? "" : " ") + v, "cmd");
      if (v.trim()) {
        s.hist.push(v);
        if (s.hist.length > 100) s.hist.shift();
      }
      s.hp = s.hist.length;
      try {
        runLine(v);
      } catch (e) {
        err("% Simulator error: " + e.message);
        console.error(e);
      }
      setPrompt();
      return;
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      T.inp.value = complete(v);
      return;
    }
    if (ev.key === "?") {
      ev.preventDefault();
      out(promptText() + (isFw(CUR) ? "" : " ") + v + "?", "cmd");
      help(v);
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (s.hp > 0) T.inp.value = s.hist[--s.hp];
      return;
    }
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      s.hp = Math.min(s.hist.length, s.hp + 1);
      T.inp.value = s.hist[s.hp] || "";
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      close();
      return;
    }
    if (ev.ctrlKey && /^[zZ]$/.test(ev.key)) {
      ev.preventDefault();
      out(promptText() + " " + v + "^Z", "cmd");
      T.inp.value = "";
      if (isFw(CUR)) {
        if (s.mode === "fe") fcommit();
        s.mode = "f";
      } else if (["config", "if", "vlan"].includes(s.mode)) endCfg();
      setPrompt();
      return;
    }
    if (ev.ctrlKey && /^[cC]$/.test(ev.key) && !String(getSelection())) {
      ev.preventDefault();
      out(promptText() + " " + v + "^C", "cmd");
      T.inp.value = "";
    }
  }
  function hints(o) {
    const ex = sortedIfs(o).find(
        (i) => i.phys && i.ports.some(([m, p]) => p.st === "Active" && (p._link || p._ep))
      ),
      c = (t) => `<code>${esc(t)}</code>`;
    if (isFw(o))
      return [
        c("config system interface"),
        c(`edit ${ex ? ex.k : "port5"}`),
        c("set status down"),
        c("next"),
        c("end"),
        c("get system interface physical"),
        c("execute ping 10.1.105.254"),
        "<b>?</b> lists commands, <b>Tab</b> completes",
      ].join(" ");
    const k = ex ? shortIf(ex.k).toLowerCase() : "gi1/0/1";
    const base = [
      c("enable"),
      c("conf t"),
      c(`int ${k}`),
      c("shutdown"),
      c("end"),
      c("show ip interface brief"),
    ];
    if (isSw(o))
      base.push(c("show interfaces status"), c("show vlan brief"), c("switchport access vlan 200"));
    else base.push(c("show ip route"), c("ping 10.1.105.20"));
    return base.join(" ") + " · <b>?</b> lists commands, <b>Tab</b> completes, <b>↑</b> history";
  }
  function open(d) {
    const o = own(d);
    if (!canCli(o)) return;
    ui();
    CUR = o;
    const s = o.cfg.sess;
    T.box.hidden = false;
    T.title.textContent = o.cfg.host;
    T.sub.textContent = [
      o.twin ? (isFw(o) ? "HA pair with " : "stack with ") + shortName(o.twin) : "",
      o.hw && o.hw.model ? o.hw.model : KIND[o.kind].label,
      "simulated console",
    ]
      .filter(Boolean)
      .join(" · ");
    T.out.textContent = "";
    if (!s.log.length) {
      note(
        `Console to ${o.name}${o.twin ? " (one config for both " + (isFw(o) ? "HA units" : "stack members") + ")" : ""}.`
      );
      note(
        "Built from the port mapping and the LLD. A change is simulated: it stays in this tab while you work and shows on every view, nothing is sent to a device, and a reload or closing the tab starts you from the live design; the impact report says what it does, and Revert all undoes it now."
      );
      out("");
    } else for (const [t, cl] of s.log) addLine(t, cl);
    T.help.innerHTML = "Try " + hints(o);
    setPrompt();
    place();
    T.inp.value = "";
    T.inp.focus();
    T.out.scrollTop = T.out.scrollHeight;
  }
  function close() {
    if (T) T.box.hidden = true;
  }
  function run(name, line) {
    const d = devs[name];
    if (!canCli(d)) return null;
    if (!T || T.box.hidden || CUR !== own(d)) open(d);
    const n = CUR.cfg.sess.log.length;
    out(promptText() + (isFw(CUR) ? "" : " ") + line, "cmd");
    runLine(line);
    setPrompt();
    return CUR.cfg.sess.log
      .slice(n + 1)
      .map((x) => x[0])
      .join("\n");
  }

  /* ---- what each VLAN and VRF is for */
  const VLI = {
    1: ["Default VLAN", "Native VLAN on the trunks. No traffic is planned on it.", "l2"],
    2: [
      "Underlay to the firewall",
      "U-SW to the FW TRANSPORT VDOM over Po2, a /31 running OSPF 1.",
      "ospf",
    ],
    3: ["Underlay, second path", "Second U-SW to FW TRANSPORT link. Shut in the LLD.", "ospf"],
    4: [
      "CE01 transport (VPN 0)",
      "CE01 Gi0/0/0.4 to FW TRANSPORT. Carries the IPsec tunnels of one TLOC.",
      "vpn0",
    ],
    5: [
      "CE01 transport (VPN 0)",
      "CE01 Gi0/0/0.5 to FW TRANSPORT. The second TLOC of CE01.",
      "vpn0",
    ],
    6: ["CE02 transport (VPN 0)", "CE02 Gi0/0/0.6 to FW TRANSPORT.", "vpn0"],
    7: ["CE02 transport (VPN 0)", "CE02 Gi0/0/0.7 to FW TRANSPORT.", "vpn0"],
    8: [
      "CE01 service (VPN 1)",
      "CE01 Gi0/0/1.8 to FW SERVICE. OSPF 1 cost 1, so CE01 is the preferred edge.",
      "vpn1",
    ],
    9: ["CE02 service (VPN 1)", "CE02 Gi0/0/1.9 to FW SERVICE. OSPF 1 cost 100, standby.", "vpn1"],
    10: ["SD-WAN controllers (VPN 0)", "vManage, vSmart and vBond VMs on the ESXi host.", "vpn0"],
    11: ["SD-WAN controllers (VPN 0)", "vManage, vSmart and vBond VMs on the ESXi host.", "vpn0"],
    12: ["SD-WAN controllers (VPN 0)", "vManage, vSmart and vBond VMs on the ESXi host.", "vpn0"],
    20: [
      "GOV / Terminal 6 hand-off",
      "DC CE Gi0/0/2.20 to the DC firewall 100.64.75.3. Static routes to 10.1.5.0/24 and 10.3.3.0/24 point here.",
      "vpn1",
    ],
    21: [
      "GOV / Terminal 6 backup",
      "CC CE Gi0/0/2.21 to the CC firewall 100.64.75.10. Used when the DC path is down.",
      "vpn1",
    ],
    99: [
      "Device management (VPN 500)",
      "The switch SVI lives here. The CE subinterface .99 is its gateway, reached through VPN 500.",
      "vpn500",
    ],
    100: [
      "VTS servers",
      "Radar core: sensor fusion, decision support, persistence, VMware, iLO, SAN and remote power switches.",
      "vpn1",
    ],
    101: ["VTS clients", "Operator workstations: traffic display and radar video.", "vpn1"],
    102: [
      "Radar site equipment",
      "Extractor and tracker, radar controller, remote power switch, SCADA and UPS.",
      "vpn1",
    ],
    200: ["Informatics servers", "Web, middleware, backend, database, logs and SAN.", "vpn1"],
    201: ["Informatics clients", "Informatics PCs, printers and PoE clocks.", "vpn1"],
    300: ["CCTV servers", "Milestone recording servers and their iDRAC.", "vpn1"],
    301: ["CCTV", "Cameras (HD and thermal) and Milestone workstations.", "vpn1"],
    400: ["Test", "Test copies of the VTS servers and test radar equipment.", "vpn1"],
    500: ["Backup", "Veeam backup servers and their iLO.", "vpn1"],
  };
  const VCAT = {
    vpn0: ["VPN 0 transport", VC.vpn0],
    vpn1: ["VPN 1 service", VC.vpn1],
    vpn500: ["VPN 500 management", VC.vpn500],
    ospf: ["Underlay", VC.ospf],
    l2: ["Layer 2", VC.l2],
  };
  function vlanMeaning(o, v) {
    if (v === 9 && o.kind === "usw")
      return [
        "SD-WAN management (VPN 512)",
        "NMS and ESXi management, 100.65.0.0/29. The U-SW SVI is the gateway.",
        "vpn500",
      ];
    if (v === 100 && o.site.key === "BR-GOV")
      return [
        "GOV users",
        "Crises Office users, 10.1.5.0/24, reached through the Ismailia DC firewall.",
        "vpn1",
      ];
    const roles = [
      ...new Set(
        o.ports
          .concat(o.twin ? o.twin.ports : [])
          .filter((p) => String(p.vlan) === String(v) && p.role && p.st !== "Spare")
          .map((p) => p.role)
      ),
    ];
    if (roles.some((r) => /MPLS|Private1/i.test(r)))
      return [
        "WAN circuit pass-through",
        "Carries the " +
          (roles.some((r) => /MPLS/i.test(r)) ? "mpls" : "private1") +
          " circuit across this switch to the CE.",
        "vpn0",
      ];
    return (
      VLI[v] || [
        "VLAN " + v,
        roles.length ? "Used by: " + roles.slice(0, 3).join(", ") : "Not described in the design.",
        "l2",
      ]
    );
  }
  function subnetOf(o, v) {
    const L = LSITE[o.site.key];
    if (L) {
      const g = L.gw.find((g) => +g[0].slice(1) === v);
      if (g) {
        const [ip, l] = g[1].split("/");
        return `${netOf(ip, +l)}/${l} · gateway ${ip} on the CE`;
      }
    }
    if (v === 99) {
      const i = o.cfg.ifs.get("Vlan99");
      if (i && i.ip) return `${netOf(i.ip, i.len)}/${i.len} · SVI ${i.ip}`;
    }
    const c = new Map();
    for (const r of Object.values(DATA.ip))
      if (r.site === o.site.key && r.vlan === v && r.gw && ipOk(r.gw)) {
        const k = r.gw + "|" + (r.mask || "");
        c.set(k, (c.get(k) || 0) + 1);
      }
    if (!c.size) return "";
    const [gw, mask] = [...c].sort((a, b) => b[1] - a[1])[0][0].split("|");
    let l = mask && ipOk(mask) ? m2len(mask) : 24;
    if (l < 0) l = 24;
    return `${netOf(gw, l)}/${l} · gateway ${gw}`;
  }
  const listPorts = (a) =>
    a.length > 6 ? a.slice(0, 6).join(", ") + ` +${a.length - 6}` : a.join(", ");
  function vlanHtml(o) {
    const c = o.cfg,
      ifs = sortedIfs(o).filter((i) => i.phys);
    const used = new Set([...c.vlans.keys()]);
    for (const i of ifs) if (i.mode === "access") used.add(i.vlan);
    const rows = [...used]
      .sort((a, b) => a - b)
      .map((v) => {
        const [t, d, cat] = vlanMeaning(o, v),
          col = css(VCAT[cat][1]),
          missing = !c.vlans.has(v);
        const acc = ifs.filter((i) => i.mode === "access" && i.vlan === v),
          hosts = acc.filter((i) => i.ports.some(([m, p]) => p._ep && p.st === "Active")).length;
        const tr = ifs.filter(
          (i) =>
            i.mode === "trunk" &&
            allowedHas(i, v) &&
            i.ports.some(([m, p]) => p.st === "Active" && (p._link || p._ep))
        );
        const svi = c.ifs.get("Vlan" + v),
          sub = subnetOf(o, v);
        const meta = [
          sub,
          svi && svi.ip && v !== 99 ? `SVI ${svi.ip}/${svi.len}` : "",
          hosts ? `${hosts} host${hosts > 1 ? "s" : ""}` : "",
          acc.length ? "access " + listPorts(acc.map((i) => shortIf(i.k))) : "",
          tr.length
            ? "trunk " +
              listPorts(
                tr.map((i) => {
                  const p = i.ports.find(([m, p]) => p._peer || p._ep);
                  return (
                    shortIf(i.k) +
                    (p ? " → " + shortName(p[1]._peer || { name: p[1]._ep.name }) : "")
                  );
                })
              )
            : "",
        ].filter(Boolean);
        return `<div class="vl${missing ? " miss" : ""}" style="--vc:${col}"><div class="vh"><b>VLAN ${v}</b><span>${esc(t)}</span><em>${esc(VCAT[cat][0])}</em></div>
      <div class="vd">${esc(d)}${missing ? " <strong>Deleted in the simulation, its ports are inactive.</strong>" : ""}</div>${meta.length ? `<div class="vm">${meta.map(esc).join(" · ")}</div>` : ""}</div>`;
      });
    return `<div class="sec"><h4>VLANs on this ${o.twin ? "stack" : "switch"} (${used.size})</h4><p class="lead">${o.kind === "usw" ? "The underlay switch routes with OSPF. These VLANs tie it to the firewall, the CEs and the SD-WAN servers." : "Layer 2 only. The gateway of each user VLAN is the CE at a site, or the FW SERVICE VDOM at a DC."}</p><div class="vls">${rows.join("")}</div></div>`;
  }
  const VRF = {
    0: [
      "VPN 0 · transport",
      "Global table. Holds the WAN circuits (TLOCs), builds the IPsec tunnels and the control connections to vBond, vSmart and vManage. No user traffic is routed here.",
      "vpn0",
    ],
    1: [
      "VPN 1 · service",
      "All user and server traffic. Routes between sites come from OMP. The user VLANs end here as subinterfaces.",
      "vpn1",
    ],
    500: [
      "VPN 500 · device management",
      "Reaches the switch management SVIs on VLAN 99. At the DCs it runs OSPF 500 and is redistributed into OMP.",
      "vpn500",
    ],
  };
  const vrfsOf = (o) =>
    [
      ...new Set(
        sortedIfs(o)
          .map((i) => i.vrf)
          .filter(Boolean)
          .concat(o.cfg.routes.map((r) => r.vrf).filter(Boolean))
      ),
    ].sort((a, b) => +a - +b);
  function vrfHtml(o) {
    const groups = [null].concat(vrfsOf(o));
    const rows = groups.map((v) => {
      const key = v || "0",
        [t, d, cat] = VRF[key] || ["VRF " + v, "Added in the simulation.", "l2"],
        col = css(VCAT[cat][1]);
      const ifs = sortedIfs(o).filter((i) => (i.vrf || null) === v && (i.ip || v)),
        rt = o.cfg.routes.filter((r) => (r.vrf || null) === v);
      const tr =
        ifs
          .map((i) => {
            const vl =
              i.dot1q != null && v === "1" && VLI[i.dot1q]
                ? (i.dot1q >= 100 ? "gateway of VLAN " : "VLAN ") + i.dot1q + ", " + VLI[i.dot1q][0]
                : i.desc;
            return `<tr><td>${esc(shortIf(i.k))}${i.shut ? " <strong>shut</strong>" : ""}</td><td>${esc(i.ip ? i.ip + "/" + i.len : "no address")}</td><td>${esc(vl || "")}</td></tr>`;
          })
          .join("") +
        rt
          .map(
            (r) =>
              `<tr><td>static</td><td>${esc(r.net + "/" + r.len)}</td><td>via ${esc(r.via)}</td></tr>`
          )
          .join("");
      return `<div class="vl" style="--vc:${col}"><div class="vh"><b>${v ? "VRF " + esc(v) : "Global"}</b><span>${esc(t)}</span></div><div class="vd">${esc(d)}</div>${tr ? `<table>${tr}</table>` : ""}</div>`;
    });
    return `<div class="sec"><h4>VRFs on this router (${groups.length})</h4><p class="lead">On a Cisco SD-WAN edge every VPN is a VRF. VPN 0 is the global table, VPN 1 and VPN 500 are VRF 1 and VRF 500.</p><div class="vls">${rows.join("")}</div></div>`;
  }
  function infoHtml(d) {
    const o = own(d);
    if (!o || !o.cfg) return "";
    try {
      return isSw(o) ? vlanHtml(o) : isRt(o) ? vrfHtml(o) : "";
    } catch (e) {
      console.error(e);
      return "";
    }
  }
  buildAll();
  BASE = evalNet();
  LAST = BASE;
  for (const n in devs) {
    const d = devs[n];
    if (own(d).cfg) d._sig = d.ports.map(() => 0).join("");
  }
  /* the device sheet is the default view; opening a device leaves the impact report */
  const _renderDevice0 = renderDevice;
  renderDevice = function (d) {
    SIMVIEW = false;
    _renderDevice0(d);
  };
  loadSim();
  return {
    infoHtml,
    linkDown,
    connDown,
    apply,
    open,
    close,
    canCli,
    run,
    reset,
    renderImpact,
    printReport,
    revertDevice,
    /* one interface of a device as show running-config prints it, or null */
    ifText: (d, key) => {
      const o = own(d),
        i = canCli(o) && o.cfg.ifs.get(key),
        prev = CUR;
      if (!i) return null;
      CUR = o;
      try {
        return ifLines(i);
      } finally {
        CUR = prev;
      }
    },
    rows: () => ROWS.slice(),
    simView: () => SIMVIEW,
    overlay: () => SIMOV,
    state: () => ({ changes: STATE.n, last: LAST, base: BASE }),
    own,
  };
})();
