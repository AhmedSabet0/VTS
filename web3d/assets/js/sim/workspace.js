/* Packet simulator workspace: the network on a flat canvas, PDUs moving over its cables, the
   event list, the play controls and the PDU list. All forwarding is engine.js; this file draws. */
"use strict";

const PKT = (() => {
  const E = NetEngine;
  const NS = "http://www.w3.org/2000/svg";
  const PALETTE = ["#0f7c8a", "#a8166a", "#c77700", "#3b5fc0", "#4c8a2b", "#7a4fc0", "#b5402f", "#5a6b7a"];
  const TYPES = ["ARP", "ICMP", "TCP", "UDP", "IPsec"];
  const TYPE_COL = { ARP: "#c77700", ICMP: "#0f7c8a", TCP: "#3b5fc0", UDP: "#4c8a2b", IPsec: "#7a4fc0" };

  const ST = {
    on: false,
    mode: "sim", // sim: step by step, rt: at once
    tool: "select",
    cold: false,
    live: true,
    labels: false,
    spare: false,
    trail: true,
    speed: 2,
    playing: false,
    cursor: -1, // tick shown on the canvas
    down: new Set(),
    liveDown: new Set(),
    cut: new Set(),
    patched: new Set(),
    unplugged: new Set(),
    hostCfg: new Map(),
    closed: new Map(),
    show: new Set(TYPES),
    pdus: [],
    scen: 0,
    scens: [{ name: "Scenario 0", pdus: [] }],
    sel: null, // selected item key
    selEv: null,
    pick: null, // first end of a PDU being drawn
    focus: null, // the flow of the connection test: only its way is marked
    layout: {},
  };
  let net = null,
    run = null,
    notes = [],
    cableEl = new Map(),
    itemEl = new Map();
  const items = new Map(); // key -> {key, node, kind, label, x, y, site, dev|ep}
  const siteBox = new Map();
  const view = { x: 0, y: 0, k: 0.3 };
  let root = null,
    svg = null,
    world = null,
    gC = null,
    gN = null,
    gP = null,
    gS = null;

  const h = (s) => esc(s);
  const nodeOf = (id) => net && net.nodes.get(id);
  const nodeName = (id) => {
    const n = nodeOf(id);
    if (!n) return id;
    return n.role === "host" && n.ep ? n.ep.name : n.members ? n.id.replace(/0?1$/, "01/02") : n.id;
  };
  const keyOf = (o) => (o.conns ? o.id : o.name);
  const epIp = (id) => {
    const n = nodeOf(id);
    if (!n) return "";
    const i = [...n.ifs.values()].find((i) => i.ip && n.kind === "host");
    if (i) return i.ip;
    const it = items.get(id);
    return (it && it.dev && it.dev.ip) || ([...n.ifs.values()].find((i) => i.ip) || {}).ip || "";
  };

  /* ------------------------------------------------------------------ the network */
  function rebuild(keepRun) {
    const spec = NETMODEL.build();
    notes = spec.notes;
    for (const n of spec.nodes) {
      const c = ST.hostCfg.get(n.id);
      if (c && n.ifs.length) {
        Object.assign(n.ifs[0], { ip: c.ip || null, len: c.len });
        n.routes = c.gw ? [{ vrf: "h", net: "0.0.0.0", len: 0, via: c.gw }] : [];
        n.gwAssumed = false;
      }
      if (ST.closed.has(n.id)) n.closed = [...ST.closed.get(n.id)];
    }
    spec.warm = !ST.cold;
    net = new E.Net(spec);
    applyState();
    if (run && keepRun) run.net = net;
    else {
      run = new E.Run(net);
      ST.cursor = -1;
      ST.selEv = null;
    }
  }
  function applyState() {
    net.downNodes = new Set([...ST.down, ...(ST.live ? ST.liveDown : [])]);
    net.cut = new Set(ST.cut);
    net.patched = new Set(ST.patched);
    net.unplugged = new Set(ST.unplugged);
    net.warm = !ST.cold;
    net.converge();
  }
  function changed(msg) {
    applyState();
    paintState();
    renderPdus();
    WIN.refresh();
    PROBE.again();
    if (msg) say(msg);
  }
  /* what the monitor sees down is down here too */
  function readLive() {
    const S = window.__live && window.__live.LV.st;
    if (!S) return false;
    const next = new Set();
    for (const n in S.devices) if (S.devices[n].status === "down") next.add(n);
    const byHost = new Map();
    for (const e of eps) byHost.set(e.name + "|" + (e.ip || ""), e.id);
    for (const k in S.hosts) if (S.hosts[k].status === "down") next.add(byHost.get(k) || byHost.get(k.split("|").slice(0, 2).join("|")) || k);
    const same = next.size === ST.liveDown.size && [...next].every((x) => ST.liveDown.has(x));
    if (same) return false;
    ST.liveDown = next;
    return true;
  }

  /* ------------------------------------------------------------------ layout */
  const PX = 78,
    PY = 72;
  function layout() {
    items.clear();
    siteBox.clear();
    const hostsOf = (k) => sites[k].endpoints.slice();
    const put = (key, x, y, o) => items.set(key, { key, x, y, ...o });
    const devItem = (d, x, y) => put(d.name, x, y, { dev: d, node: NETMODEL.nid(d), kind: d.kind === "ghost" ? "router" : d.kind === "ext" ? "cloud" : d.kind, label: d.kind === "ext" ? d.name : shortName(d), site: d.site.key });
    const grid = (k, list, x0, y0, cols) => {
      list.forEach((e, i) => put(e.id, x0 + (i % cols) * PX + PX / 2, y0 + Math.floor(i / cols) * PY + PY / 2, { ep: e, node: e.id, kind: SIMICON.hostKind(e.name, e.role), label: e.name, site: k }));
      return Math.ceil(list.length / cols) * PY;
    };
    const box = (k, x, y, w, hh) => siteBox.set(k, { x, y, w, h: hh, t: sites[k].title.replace(/ \(.*\)/, "") });
    const by = (k, t) => sites[k].devices.filter((d) => !d.hidden && t(d)).sort((a, b) => (a.name < b.name ? -1 : 1));

    /* a site above the data centers hangs upside down, so its edge router is the end nearest them */
    const branch = (k, x, y, cols) => {
      const hs = hostsOf(k),
        c = cols || 4,
        w = Math.max(c, 3) * PX + 24,
        rows = Math.max(3, Math.ceil(hs.length / c)) * PY;
      grid(k, hs, x + 12, y + 34, c);
      const sw = by(k, (d) => d.kind === "asw"),
        ce = by(k, (d) => d.kind === "router" || d.ghost);
      sw.forEach((d, i) => devItem(d, x + w / 2 + (i - (sw.length - 1) / 2) * 110, y + 34 + rows + 40));
      ce.forEach((d) => devItem(d, x + w / 2, y + 34 + rows + 132));
      box(k, x, y, w, 34 + rows + 182);
      return w;
    };
    const A = ["BR-PORT-FOUAD", "BR-RAS-ELESH", "BR-KAP", "BR-KANTARA01", "BR-BALLAH", "BR-FERDAN01", "BR-KOBA", "BR-IRSAL"],
      B = ["BR-TOSSON", "BR-FANARA", "BR-GENIVA", "BR-SOUTH-GENIVA", "BR-SHALOFA", "BR-SOUTH-SHALOFA", "BR-PORT-TAWFIK"];
    const BW = 4 * PX + 24,
      GAP = 34,
      R1 = 0,
      R2 = 500;
    A.forEach((k, i) => branch(k, (i % 4) * (BW + GAP) + (i > 3 ? 0 : 0), i < 4 ? R1 : R2));
    const midX = 4 * (BW + GAP) + 20;
    branch("BR-MARINA", midX + 150, R1, 5);
    /* the control center has its own firewall pair and a third switch */
    {
      const k = "CC-ISMAILIA",
        cols = 9,
        w = cols * PX + 24,
        y = R2;
      grid(k, hostsOf(k), midX + 12, y + 34, cols);
      const y1 = y + 34 + 3 * PY + 40;
      by(k, (d) => d.kind === "asw").forEach((d, i) => devItem(d, midX + w / 2 - 130 + i * 130, y1));
      const fw = by(k, (d) => d.kind === "fw");
      fw.forEach((d, i) => devItem(d, midX + w / 2 - 210 + i * 110, y1 + 92));
      by(k, (d) => d.kind === "router").forEach((d) => devItem(d, midX + w / 2 + 120, y1 + 92));
      box(k, midX, y, w, 34 + 3 * PY + 182);
    }
    const bX = midX + 9 * PX + 24 + 54;
    B.forEach((k, i) => branch(k, bX + (i % 4) * (BW + GAP), i < 4 ? R1 : R2));

    /* data centers: underlay on top, servers at the bottom */
    const dc = (k, x, y, cols) => {
      const hs = hostsOf(k),
        up = hs.filter((e) => e.conns.some((c) => c.dev.kind === "usw")),
        low = hs.filter((e) => !up.includes(e)).sort((a, b) => (a.vlan || 0) - (b.vlan || 0));
      const w = cols * PX + 24,
        cx = x + w / 2;
      by(k, (d) => d.kind === "usw").forEach((d, i) => devItem(d, cx - 62 + i * 124, y + 66));
      up.forEach((e, i) => put(e.id, cx - 260 - i * PX, y + 66, { ep: e, node: e.id, kind: "server", label: e.name, site: k }));
      const fw = by(k, (d) => d.kind === "fw"),
        ce = by(k, (d) => d.kind === "router");
      fw.forEach((d, i) => devItem(d, cx + (i - (fw.length - 1) / 2) * 124, y + 176));
      ce.forEach((d, i) => devItem(d, cx + (i ? 1 : -1) * 235, y + 176));
      by(k, (d) => d.kind === "asw").forEach((d, i) => devItem(d, cx - 62 + i * 124 + (i > 1 ? 60 : 0), y + 286));
      const hh = grid(k, low, x + 12, y + 340, cols);
      box(k, x, y, w, 340 + hh + 12);
      return w;
    };
    const DY = 1120,
      total = bX + 4 * (BW + GAP);
    const wP = 10 * PX + 24,
      wI = 11 * PX + 24,
      wS = 9 * PX + 24,
      ix = midX + (9 * PX + 24) / 2 - wI / 2;
    dc("DC-PORTSAID", Math.max(0, ix - 470 - wP), DY, 10);
    dc("DC-ISMAILIA", ix, DY, 11);
    dc("DC-SUEZ", Math.min(total - wS, ix + wI + 470), DY, 9);
    /* the two cascaded sites sit beside the firewall that feeds them */
    const gx = ix + wI + 70;
    grid("BR-GOV", hostsOf("BR-GOV"), gx + 60, DY + 256, 2);
    by("BR-GOV", (d) => d.kind === "asw").forEach((d) => devItem(d, gx + 60 + PX, DY + 206));
    box("BR-GOV", gx + 20, DY + 136, 2 * PX + 80, 210);
    const T6 = devs["Terminal 6"];
    if (T6) {
      devItem(T6, ix - 200, DY + 216);
      box("X-T6", ix - 290, DY + 136, 180, 140);
    }
    for (const k in ST.layout) if (items.has(k)) Object.assign(items.get(k), ST.layout[k]);
  }

  /* ------------------------------------------------------------------ drawing */
  const el = (tag, at, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in at) e.setAttribute(k, at[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  function draw() {
    gS.textContent = gC.textContent = gN.textContent = gP.textContent = "";
    cableEl = new Map();
    itemEl = new Map();
    for (const [k, b] of siteBox) {
      const g = el("g", { class: "site", "data-site": k }, gS);
      el("rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx: 6 }, g);
      el("text", { x: b.x + 2, y: b.y - 9 }, g).textContent = b.t;
    }
    for (const c of net.cables.values()) {
      const a = items.get(c.da),
        b = items.get(c.db);
      if (!a || !b) continue;
      const g = el("g", { class: `cb c-${c.cls} m-${c.media}${c.backup ? " bk" : ""}`, "data-cable": c.id }, gC);
      const hit = el("path", { class: "hit" }, g),
        ln = el("path", { class: "ln" }, g),
        la = el("path", { class: "lt" }, g),
        lb = el("path", { class: "lt" }, g);
      const ta = el("text", { class: "pt" }, g),
        tb = el("text", { class: "pt" }, g);
      ta.textContent = c.a[1];
      tb.textContent = c.b[1];
      cableEl.set(c.id, { c, g, hit, ln, la, lb, ta, tb });
    }
    for (const it of items.values()) {
      const g = el("g", { class: `nd k-${it.kind}${it.ep ? " host" : ""}`, "data-key": it.key }, gN);
      el("rect", { class: "sel", x: -30, y: -25, width: 60, height: 50, rx: 6 }, g);
      const ic = el("g", { class: "ic" }, g);
      ic.innerHTML = SIMICON.svg(it.kind);
      const t = el("text", { y: it.ep ? 27 : 30 }, g);
      t.textContent = it.label;
      const st = el("g", { class: "bad" }, g);
      st.innerHTML = `<path d="M-15-15 15 15M15-15-15 15"/>`;
      itemEl.set(it.key, g);
    }
    offsets();
    place();
    paintState();
  }
  /* two cables between the same pair must not lie on top of each other */
  let off = new Map();
  function offsets() {
    off = new Map();
    const by = new Map();
    for (const { c } of cableEl.values()) {
      const k = [c.da, c.db].sort().join("~");
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(c);
    }
    for (const l of by.values()) l.forEach((c, i) => off.set(c.id, (i - (l.length - 1) / 2) * 9 * (c.da < c.db ? 1 : -1)));
  }
  function ends(c) {
    const a = items.get(c.da),
      b = items.get(c.db),
      dx = b.x - a.x,
      dy = b.y - a.y,
      L = Math.hypot(dx, dy) || 1,
      o = off.get(c.id) || 0,
      nx = (-dy / L) * o,
      ny = (dx / L) * o;
    return [a.x + nx, a.y + ny, b.x + nx, b.y + ny, dx / L, dy / L, L];
  }
  function place(only) {
    for (const it of items.values()) if (!only || only === it.key) itemEl.get(it.key).setAttribute("transform", `translate(${it.x} ${it.y})`);
    for (const x of cableEl.values()) {
      if (only && x.c.da !== only && x.c.db !== only) continue;
      const [x1, y1, x2, y2, ux, uy, L] = ends(x.c);
      const d = `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`;
      x.ln.setAttribute("d", d);
      x.hit.setAttribute("d", d);
      const r = Math.min(30, L * 0.3),
        ang = (Math.atan2(uy, ux) * 180) / Math.PI;
      x.la.setAttribute("transform", `translate(${x1 + ux * r} ${y1 + uy * r})`);
      x.lb.setAttribute("transform", `translate(${x2 - ux * r} ${y2 - uy * r})`);
      const flip = Math.abs(ang) > 90;
      const pt = (t, px, py, anchorStart) => {
        t.setAttribute("transform", `translate(${px} ${py}) rotate(${flip ? ang + 180 : ang})`);
        t.setAttribute("text-anchor", anchorStart !== flip ? "start" : "end");
        t.setAttribute("dy", -3);
      };
      pt(x.ta, x1 + ux * (r + 7), y1 + uy * (r + 7), true);
      pt(x.tb, x2 - ux * (r + 7), y2 - uy * (r + 7), false);
    }
  }
  const MARK = { up: "M-4 3.5 0-4 4 3.5Z", down: "M-4-3.5 0 4 4-3.5Z", blocked: "M-3.5 0A3.5 3.5 0 1 0 3.5 0 3.5 3.5 0 1 0-3.5 0Z", off: "" };
  /* what differs here from the design: said on the drawing for as long as it does */
  function changes() {
    const c = SIMX.state().changes,
      d = ST.down.size,
      k = ST.cut.size,
      n = (x, w) => (x ? `${x} ${w}${x > 1 ? "s" : ""}` : "");
    const l = [n(c, "configuration change"), d ? n(d, "device") + " switched off" : "", k ? n(k, "cable") + " cut" : "", ST.patched.size ? n(ST.patched.size, "cable") + " moved" : "", ST.hostCfg.size ? n(ST.hostCfg.size, "host") + " changed" : ""].filter(Boolean);
    const p = root.querySelector("#smChg");
    p.hidden = !l.length;
    p.firstChild.textContent = l.join(", ");
  }
  async function undoAll() {
    for (const k of ["down", "cut", "patched", "unplugged", "hostCfg"]) ST[k].clear();
    if (SIMX.state().changes) await SIMX.reset();
    stale = false;
    rebuild(true);
    draw();
    trail();
    WIN.refresh();
    PROBE.again();
    say("Every cable, device, address and setting is back to the design.");
  }
  function paintState() {
    if (!gC) return;
    changes();
    for (const x of cableEl.values()) {
      const up = net.cableUp(x.c),
        pl = net.plugged(x.c);
      x.g.classList.toggle("down", pl && !up);
      x.g.classList.toggle("off", !pl);
      x.g.classList.toggle("cut", ST.cut.has(x.c.id));
      const A = net.light(x.c, x.c.a),
        B = net.light(x.c, x.c.b);
      x.la.setAttribute("d", MARK[A]);
      x.lb.setAttribute("d", MARK[B]);
      x.la.setAttribute("class", "lt " + A);
      x.lb.setAttribute("class", "lt " + B);
    }
    for (const it of items.values()) {
      const g = itemEl.get(it.key),
        n = net.nodes.get(it.node);
      const dn = net.downNodes.has(it.key) || !n;
      g.classList.toggle("dn", dn);
      g.classList.toggle("live", dn && ST.live && ST.liveDown.has(it.key) && !ST.down.has(it.key));
      g.classList.toggle("stby", !!(n && n.ha && !net.active(n.id) && !dn));
      g.classList.toggle("on", ST.sel === it.key);
      g.classList.toggle("p1", !!ST.pick && ST.pick === it.key);
    }
    const c = root.querySelector("#smState");
    const dv = net.downNodes.size,
      cc = ST.cut.size,
      u = [...net.edges].length;
    c.textContent = `${u} SD-WAN edges, ${dv ? dv + " device" + (dv > 1 ? "s" : "") + " down" : "all devices up"}${cc ? `, ${cc} cable${cc > 1 ? "s" : ""} cut` : ""}`;
  }

  /* ---- pan and zoom */
  function setView(x, y, k) {
    view.k = Math.max(0.1, Math.min(3, k));
    view.x = x;
    view.y = y;
    world.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${view.k.toFixed(4)})`);
    svg.classList.toggle("z0", view.k < 0.42);
    svg.classList.toggle("z1", view.k >= 0.42 && view.k < 0.8);
    svg.classList.toggle("z2", view.k >= 0.8);
    svg.style.setProperty("--st", Math.max(15, Math.min(50, 12 / view.k)).toFixed(1) + "px");
    svg.style.setProperty("--ek", Math.max(1, Math.min(4, 0.8 / view.k)).toFixed(2));
  }
  let vt = null;
  function glide(x, y, k, ms) {
    cancelAnimationFrame(vt);
    const a = { ...view },
      t0 = performance.now(),
      d = REDUCED ? 1 : ms || 450;
    const step = (t) => {
      const p = Math.min(1, (t - t0) / d),
        e = 1 - (1 - p) ** 3;
      setView(a.x + (x - a.x) * e, a.y + (y - a.y) * e, a.k * (k / a.k) ** e);
      if (p < 1) vt = requestAnimationFrame(step);
    };
    vt = requestAnimationFrame(step);
  }
  function fitBox(x0, y0, x1, y1, pad, max) {
    const r = svg.getBoundingClientRect(),
      p = pad == null ? 40 : pad;
    if (!r.width) return;
    const k = Math.min(max || 1.5, (r.width - 2 * p) / Math.max(1, x1 - x0), (r.height - 2 * p) / Math.max(1, y1 - y0));
    glide(r.width / 2 - ((x0 + x1) / 2) * k, r.height / 2 - ((y0 + y1) / 2) * k, k);
  }
  function fitAll() {
    let b = [1e9, 1e9, -1e9, -1e9];
    for (const s of siteBox.values()) b = [Math.min(b[0], s.x), Math.min(b[1], s.y), Math.max(b[2], s.x + s.w), Math.max(b[3], s.y + s.h)];
    fitBox(...b, 24);
  }
  function fitKeys(keys, pad) {
    const l = [...keys].map((k) => items.get(k)).filter(Boolean);
    if (!l.length) return;
    fitBox(Math.min(...l.map((i) => i.x)) - 60, Math.min(...l.map((i) => i.y)) - 60, Math.max(...l.map((i) => i.x)) + 60, Math.max(...l.map((i) => i.y)) + 60, pad || 50, 1.15);
  }
  function fitSite(k) {
    const b = siteBox.get(k);
    if (b) fitBox(b.x, b.y, b.x + b.w, b.y + b.h, 30);
  }
  /* keep the PDU on screen without jumping about */
  function keepIn(it) {
    const r = svg.getBoundingClientRect(),
      x = it.x * view.k + view.x,
      y = it.y * view.k + view.y,
      m = 70;
    if (x > m && x < r.width - m && y > m && y < r.height - m) return;
    glide(r.width / 2 - it.x * view.k, r.height / 2 - it.y * view.k, view.k, 350);
  }

  /* ------------------------------------------------------------------ PDUs on the canvas */
  const tickOf = (e) => e.t;
  function trail() {
    for (const x of cableEl.values()) {
      x.g.classList.remove("hot");
      x.ln.style.stroke = "";
    }
    if (!ST.trail || !run) return;
    for (const e of run.events) {
      if (e.t > ST.cursor || !e.cable || !ST.show.has(e.type) || (ST.focus && e.flow !== ST.focus)) continue;
      const x = cableEl.get(e.cable);
      if (!x) continue;
      x.g.classList.add("hot");
      x.ln.style.stroke = e.color;
    }
  }
  const endPt = (c, node, port) => (c.a[0] === node && (port == null || c.a[1] === port) ? items.get(c.da) : items.get(c.db));
  let anim = null;
  /* a flight that is cut short still ends, or the step that waits for it would hold Play for good */
  let landed = null;
  function land() {
    cancelAnimationFrame(anim);
    if (landed) landed();
    landed = null;
  }
  function paintPdus(animate) {
    land();
    gP.textContent = "";
    let evs = run.events.filter((e) => e.t === ST.cursor && ST.show.has(e.type));
    if (!animate && evs.some((e) => e.n === ST.failEv)) evs = evs.filter((e) => e.n === ST.failEv);
    const list = [];
    const stack = new Map();
    for (const e of evs) {
      const c = e.cable && net.cables.get(e.cable);
      let to, from;
      if (c) {
        to = endPt(c, e.at, e.inPort);
        from = to === items.get(c.da) ? items.get(c.db) : items.get(c.da);
      } else to = items.get(e.at) || [...items.values()].find((i) => i.node === e.at);
      if (!to) continue;
      const n = stack.get(to.key) || 0;
      stack.set(to.key, n + 1);
      const g = el("g", { class: `pd s-${e.n === ST.failEv ? "drop" : e.st}${ST.selEv === e.n ? " on" : ""}`, "data-ev": e.n }, gP);
      const s = el("g", { class: "env" }, g);
      s.innerHTML = `<rect x="-13" y="-9" width="26" height="18" rx="2.5" fill="${e.color}"/><path d="M-12-8 0 2.5 12-8"/><g class="mk">${e.st === "drop" || e.n === ST.failEv ? `<path class="no" d="M-9-9 9 9M9-9-9 9"/>` : e.st === "accept" ? `<path class="yes" d="M4 6 9 11 18-1"/>` : e.st === "buffer" ? `<circle class="hold" cx="13" cy="8" r="5"/>` : ""}</g>`;
      list.push({ g, from, to, n });
    }
    const pos = (x, p) => {
      const tx = x.to.x + x.n * 9,
        ty = x.to.y - 30 - x.n * 5;
      if (!x.from || p >= 1) return [tx, ty];
      const e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
      return [x.from.x + (tx - x.from.x) * e, x.from.y - 30 * (1 - e) * 0.4 + (ty - x.from.y) * e];
    };
    const set = (p) => {
      for (const x of list) {
        const [a, b] = pos(x, p);
        x.g.setAttribute("transform", `translate(${a.toFixed(1)} ${b.toFixed(1)})`);
        x.g.classList.toggle("fly", p < 1);
      }
    };
    const f = evs.find((e) => !e.flood) || evs[0];
    if (f) {
      const it = list.length ? list[Math.max(0, evs.indexOf(f))] : null;
      if (it && ST.mode === "sim") keepIn(it.to);
      caption(f);
    }
    if (!animate || REDUCED || !list.length) return set(1), Promise.resolve();
    const dur = [1500, 950, 560, 300, 120][ST.speed];
    const t0 = performance.now();
    return new Promise((done) => {
      landed = done;
      const step = (t) => {
        const p = Math.min(1, (t - t0) / dur);
        set(p);
        if (p < 1 && ST.on) anim = requestAnimationFrame(step);
        else land();
      };
      set(0);
      anim = requestAnimationFrame(step);
    });
  }
  /* one line under the canvas: what this device just decided, in the engine's own words */
  function caption(e) {
    const w = e.n === ST.failEv && PROBE.why();
    if (w) return void (root.querySelector("#smCap").innerHTML = `<b class="no">${h(w.title)}</b>`);
    const last = (l) => (l.length ? l[l.length - 1][1] : "");
    const key = e.st === "drop" ? e.why : e.policy && !e.policy.session ? e.policy.why : e.tunnel ? `Encapsulated into the ${e.tunnel.color} IPsec tunnel to ${nodeName(e.tunnel.to)}.` : e.decap ? `Tunnel ends here: decrypted into VPN ${e.decap.vrf}.` : e.route ? (e.out.find((x) => x[0] === 3 && /Longest/.test(x[1])) || [0, ""])[1] : last(e.in.filter((x) => x[0] > 1)) || last(e.out);
    root.querySelector("#smCap").innerHTML = `<b class="${e.st === "drop" ? "no" : ""}">${h(nodeName(e.at))}</b> <span>${h(key || "")}</span>`;
  }
  function say(t) {
    root.querySelector("#smCap").innerHTML = `<span>${h(t)}</span>`;
  }

  /* ------------------------------------------------------------------ running */
  const lastTick = () => (run.events.length ? run.events[run.events.length - 1].t : -1);
  let busy = false;
  let turn = 0;
  async function forward() {
    if (busy) return false;
    busy = true;
    const me = ++turn;
    try {
      if (ST.cursor >= lastTick()) {
        periodic();
        let ev = run.forward();
        /* a tick that only holds filtered types is not a stop */
        let guard = 0;
        while (!run.idle() && guard++ < 200 && ev.length && !ev.some((e) => ST.show.has(e.type))) ev = run.forward();
        if (!ev.length) {
          settle();
          if (!ST.focus) say(ST.pdus.length ? "Nothing is in flight. Fire a PDU from the list to send it again." : "Nothing is in flight. Pick Simple PDU, then a source and a destination.");
          return false;
        }
        ST.cursor = run.t;
      } else {
        const t = run.events.filter((e) => e.t > ST.cursor && ST.show.has(e.type)).map(tickOf);
        ST.cursor = t.length ? Math.min(...t) : lastTick();
      }
      ST.selEv = null;
      renderEvents();
      trail();
      await paintPdus(true);
      settle();
      return true;
    } finally {
      if (me === turn) busy = false;
    }
  }
  /* drop whatever is moving, so that something else can start at once */
  function halt() {
    stop();
    land();
    turn++;
    busy = false;
  }
  function back() {
    stop();
    const t = run.events.filter((e) => e.t < ST.cursor && ST.show.has(e.type)).map(tickOf);
    if (!t.length) return;
    ST.cursor = Math.max(...t);
    ST.selEv = null;
    renderEvents();
    trail();
    paintPdus(false);
  }
  let reel = 0;
  async function play() {
    if (ST.playing) return stop();
    if (ST.focus && ST.cursor >= lastTick()) ST.cursor = ST.testFrom; // played to the end: once more
    ST.playing = true;
    const me = ++reel;
    controls();
    while (me === reel && ST.playing && ST.on) {
      const more = await forward();
      if (!more || (ST.stopAt != null && ST.cursor === ST.stopAt)) break;
      await new Promise((r) => setTimeout(r, [700, 420, 200, 80, 10][ST.speed]));
    }
    if (me !== reel) return;
    /* a test that failed ends where it failed, not on the messages that came after */
    if (ST.focus && ST.failEv && ST.playing && ST.cursor >= lastTick() && !run.events.find((e) => e.n === ST.failEv && e.st === "drop")) goto(run.events.find((e) => e.n === ST.failEv));
    stop();
  }
  function stop() {
    ST.playing = false;
    reel++;
    controls();
  }
  function controls() {
    const b = root.querySelector("#smPlay");
    b.textContent = ST.playing ? "Pause" : "Play";
    b.setAttribute("aria-pressed", ST.playing);
  }
  /* PDU results are read off the flows, never set by the drawing */
  function settle() {
    renderPdus();
  }
  function resetRun() {
    stop();
    ST.focus = ST.failEv = ST.stopAt = null;
    PROBE.clear();
    run = new E.Run(net);
    if (ST.cold) net.converge();
    ST.cursor = -1;
    ST.selEv = null;
    for (const p of ST.pdus) Object.assign(p, { flow: null, shots: [] });
    gP.textContent = "";
    trail();
    renderEvents();
    renderPdus();
    say("Simulation reset. Fire a PDU to start again.");
  }

  /* ---- the PDU list */
  let PN = 0;
  function addPdu(p) {
    const o = { id: ++PN, num: ST.pdus.length, app: "PING", ttl: 255, tos: 0, size: 100, color: PALETTE[PN % PALETTE.length], every: 0, shots: [], flow: null, ...p };
    ST.pdus.push(o);
    fire(o);
    return o;
  }
  function fire(p) {
    if (!net.nodes.get(p.src)) return say("The source of this PDU is not in the network any more.");
    if (ST.mode === "sim" && run.idle() && ST.cursor < lastTick()) ST.cursor = lastTick();
    ST.focus = ST.failEv = ST.stopAt = null;
    PROBE.clear();
    p.flow = run.send({ src: p.src, dst: p.dst, vrf: p.vrf, app: p.app, ttl: p.ttl, tos: p.tos, size: p.size, sport: p.sport, dport: p.dport, color: p.color, seq: p.shots.length + 1, ref: p.id });
    p.shots.push(p.flow);
    p.nextAt = p.every ? run.t + p.every : null;
    if (ST.mode === "rt") {
      run.drain();
      ST.cursor = lastTick();
      renderEvents();
      trail();
      paintPdus(false);
      renderPdus();
      say(resultText(p));
      return;
    }
    renderPdus();
    const a = [...items.values()].find((i) => i.node === p.src),
      b = destItem(p.dst);
    if (a) fitKeys([a.key, ...(b ? [b.key] : [])], 90);
    say(`${appLabel(p)} from ${nodeName(p.src)} to ${p.dst} is ready. Step it with Forward, or press Play.`);
  }
  function periodic() {
    for (const p of ST.pdus)
      if (p.every && p.nextAt != null && p.flow && p.flow.status !== "progress" && run.idle()) {
        p.flow = run.send({ src: p.src, dst: p.dst, vrf: p.vrf, app: p.app, ttl: p.ttl, tos: p.tos, size: p.size, sport: p.sport, dport: p.dport, color: p.color, seq: p.shots.length + 1, ref: p.id });
        p.shots.push(p.flow);
      }
  }
  /* ---- the connection test of the left panel (probe.js): worked out to the end at once, then played */
  function test(p, show) {
    halt();
    if (ST.pdus.some((x) => x.flow)) {
      run.drain();
      run.net = net;
    } else run = new E.Run(net);
    for (const n of net.nodes.values()) n.sessions.clear(); // each test meets the policy, not an old session
    ST.selEv = null;
    ST.testFrom = lastTick();
    const from = run.events.length;
    const flow = run.send({ ...p, color: "#0f7c8a" });
    run.drain();
    ST.focus = flow.id;
    ST.cursor = show ? ST.testFrom : lastTick();
    gP.textContent = "";
    trail();
    renderEvents();
    renderPdus();
    if (!show) paintPdus(false);
    return { flow, events: run.events.slice(from).filter((e) => e.flow === flow.id) };
  }
  function playTest(keys, bad) {
    halt();
    ST.failEv = bad ? bad.n : null;
    ST.stopAt = bad && bad.st === "drop" ? bad.t : null;
    fitKeys(keys, 46);
    if (ST.mode === "rt") {
      ST.cursor = lastTick();
      renderEvents();
      trail();
      return paintPdus(false);
    }
    ST.cursor = ST.testFrom;
    trail();
    renderEvents();
    return play();
  }
  /* the icon an event happened at: a stack is one node and two icons */
  function itemOf(e) {
    const c = e.cable && net.cables.get(e.cable);
    if (c) return (endPt(c, e.at, e.inPort) || {}).key || null;
    const o = e.outs[0] && net.cables.get(e.outs[0].cable);
    if (o) return (endPt(o, e.at, e.outs[0].port) || {}).key || null;
    return iconOf(e.at);
  }
  const iconOf = (id) => ([...items.values()].find((i) => i.node === id) || {}).key || null;
  /* numbers on the devices of the way, everything else steps back */
  let way = null;
  function paintPath(w) {
    way = w;
    if (!svg) return;
    svg.classList.toggle("way", !!w);
    for (const [k, g] of itemEl) {
      g.classList.toggle("onw", !!w && w.keys.has(k));
      g.classList.toggle("stop", !!w && w.bad.has(k));
      const old = g.querySelector(".wn");
      if (old) old.remove();
      const l = w && (w.num.get(k) || (w.bad.has(k) && ["!"]));
      if (!l) continue;
      const t = l.join(", "),
        wd = 15 + t.length * 6.5;
      const b = el("g", { class: "wn" }, g);
      b.innerHTML = `<g class="wz"><rect x="${-wd / 2}" y="-10" width="${wd}" height="20" rx="10"/><text y="4.5">${t}</text></g>`;
    }
    for (const [id, x] of cableEl) x.g.classList.toggle("onw", !!w && w.cables.has(id));
  }
  function goto(e) {
    if (!e) return;
    halt();
    ST.cursor = e.t;
    ST.selEv = e.n;
    renderEvents();
    trail();
    paintPdus(false);
    caption(e);
  }
  const appLabel = (p) => (p.app === "PING" ? "Ping" : p.app);
  function resultText(p) {
    const f = p.flow;
    if (!f) return "";
    const who = `${appLabel(p)} ${nodeName(p.src)} → ${p.dst}: `;
    return who + (f.status === "ok" ? `successful, ${f.done - f.sent} devices crossed there and back.` : f.status === "fail" ? "failed. " + f.why : "in progress.");
  }
  function destItem(ip) {
    for (const n of net.nodes.values()) {
      if (![...n.ifs.values()].some((i) => i.ip === ip) && !(n.alias || []).some((a) => a.ip === ip)) continue;
      const it = [...items.values()].find((i) => i.node === n.id);
      if (it) return it;
    }
    return null;
  }

  /* ------------------------------------------------------------------ panels */
  function renderEvents() {
    const box = root.querySelector("#smEv");
    const evs = run.events.filter((e) => e.t <= ST.cursor && ST.show.has(e.type));
    const from = Math.max(0, evs.length - 400);
    box.innerHTML = evs
      .slice(from)
      .map(
        (e) =>
          `<tr data-ev="${e.n}" class="${e.t === ST.cursor ? "now" : ""}${ST.selEv === e.n ? " on" : ""}"><td class="n">${(e.t / 1000).toFixed(3)}</td><td title="${e.last ? h(nodeName(e.last)) : ""}">${e.last ? h(shortId(e.last)) : "—"}</td><td title="${h(nodeName(e.at))}">${h(shortId(e.at))}</td><td><button type="button" class="tp" style="--c:${TYPE_COL[e.type]}" data-info="${e.n}" title="Open the PDU at ${h(nodeName(e.at))}">${e.type}</button></td><td class="r ${e.st}">${{ drop: "dropped", accept: "accepted", buffer: "held", origin: "created", forward: "" }[e.st]}</td></tr>`
      )
      .join("");
    root.querySelector("#smEvEmpty").hidden = evs.length > 0;
    root.querySelector("#smCaptured").textContent = ST.cursor < 0 ? "no capture" : `captured to ${(ST.cursor / 1000).toFixed(3)} s`;
    const w = root.querySelector("#smEvWrap");
    if (ST.cursor >= lastTick()) w.scrollTop = w.scrollHeight;
    PROBE.mark(ST.cursor);
  }
  const shortId = (id) => {
    const n = nodeOf(id);
    if (n && n.role === "host") return n.ep ? n.ep.name : id;
    return id.replace(/^(DC|CC|BR)-/, "").replace("ISMAILIA", "ISM").replace("PORTSAID", "PS");
  };
  function renderPdus() {
    const box = root.querySelector("#smPdu");
    box.innerHTML = ST.pdus
      .map((p) => {
        const f = p.flow,
          s = !f ? "idle" : f.status === "progress" ? "prog" : f.status;
        const label = { idle: "Not sent", prog: "In progress", ok: "Successful", fail: "Failed" }[s];
        return `<tr data-pdu="${p.id}"><td><button type="button" class="fire" data-fire="${p.id}">Fire</button></td><td class="st ${s}">${label}</td><td>${h(nodeName(p.src))}</td><td>${h(p.dstName || p.dst)}</td><td>${h(appLabel(p))}${p.dport ? " " + p.dport : ""}</td><td><i class="sw" style="background:${p.color}"></i></td><td class="n">${f && f.done != null ? ((f.done - f.sent) / 1000).toFixed(3) : "—"}</td><td>${p.every ? "every " + p.every + " ms" : "one shot"}</td><td class="n">${p.num}</td><td class="why">${f && f.status === "fail" ? h(f.why) : ""}</td><td class="ac"><button type="button" data-edit="${p.id}">Edit</button><button type="button" data-3d="${p.id}">3D</button><button type="button" data-del="${p.id}">Delete</button></td></tr>`;
      })
      .join("");
    root.querySelector("#smPduEmpty").hidden = ST.pdus.length > 0;
    root.classList.toggle("no-pdu", !ST.pdus.length);
  }
  function renderScen() {
    root.querySelector("#smScen").innerHTML = ST.scens.map((s, i) => `<option value="${i}"${i === ST.scen ? " selected" : ""}>${h(s.name)}</option>`).join("");
  }

  /* ------------------------------------------------------------------ tools */
  const TOOLS = {
    select: ["Select", "Click a device or a cable to open it, drag a device to move it"],
    pdu: ["Simple PDU", "Click the source, then the destination: a ping there and back"],
    cpdu: ["Complex PDU", "Click the source, then set the application, ports, TTL and timing"],
    cut: ["Cut cable", "Click a cable to cut it, click it again to restore it"],
    power: ["Power", "Click a device to switch it off, click it again to switch it on"],
  };
  const TICON = {
    select: "M4 2 4 16 8 12.5 10.5 18 13 17 10.5 11.5 15.5 11Z",
    pdu: "M2 5H18V16H2ZM2 5 10 11.5 18 5",
    cpdu: "M2 8 10 2 18 8V17H2ZM2 8 10 13 18 8",
    cut: "M3 17 14 4M17 17 6 4M4 17A2 2 0 1 0 4.1 17M16 17A2 2 0 1 0 16.1 17",
    power: "M10 2V10M5.5 5A7 7 0 1 0 14.5 5",
  };
  /* the test panel waits for a click on the drawing */
  const asking = (on) => svg.classList.toggle("asking", on);
  function setTool(t) {
    PROBE.stopAsking();
    ST.tool = t;
    ST.pick = null;
    root.querySelectorAll("[data-tool]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.tool === t));
    svg.dataset.tool = t;
    say(TOOLS[t][1] + ".");
    paintState();
  }
  function clickItem(it) {
    if (PROBE.take(it)) return;
    const n = net.nodes.get(it.node);
    if (ST.tool === "power") {
      if (ST.live && ST.liveDown.has(it.key) && !ST.down.has(it.key)) return say(`${it.label} is down on the real network. Turn "Live state" off to test with it up.`);
      ST.down.has(it.key) ? ST.down.delete(it.key) : ST.down.add(it.key);
      return changed(`${it.label} is ${ST.down.has(it.key) ? "off" : "on"}. Routing and tunnels were worked out again.`);
    }
    if (ST.tool === "pdu" || ST.tool === "cpdu") {
      if (!n) return;
      if (!ST.pick) {
        if (n.kind === "host" && ![...n.ifs.values()].some((i) => i.ip)) return say(`${it.label} has no IP address in the IP list, so it cannot send.`);
        if (ST.tool === "cpdu") {
          WIN.complex({ src: it.node });
          return;
        }
        ST.pick = it.key;
        say(`From ${it.label}. Now click the destination.`);
        return paintState();
      }
      const a = items.get(ST.pick);
      const dst = epIp(it.key);
      if (a.node === it.node) return say("Source and destination are the same device. Click another one.");
      if (!dst) return say(`${it.label} has no IP address to send to.`);
      ST.pick = null;
      paintState();
      const v = vrfFor(a.node, dst);
      addPdu({ src: a.node, dst, dstName: it.label, vrf: v });
      return;
    }
    ST.sel = it.key;
    paintState();
    WIN.device(it);
  }
  /* a router holds the same question in several tables: start from the one that can answer */
  function vrfFor(id, dst) {
    const n = net.nodes.get(id);
    if (!n || n.kind === "host") return undefined;
    const def = E.defaultVrf(n);
    const order = [def, ...[...n.rib.keys()].filter((k) => k !== def)];
    return order.find((k) => (net.lookup(n, k, dst) || {}).len) || order.find((k) => net.lookup(n, k, dst)) || def;
  }
  function clickCable(id) {
    const c = net.cables.get(id);
    if (!c) return;
    if (ST.tool === "cut") {
      if (!net.plugged(c)) return say("That is a backup cable position. Use Select to plug it in.");
      ST.cut.has(id) ? ST.cut.delete(id) : ST.cut.add(id);
      return changed(`${c.da.split("/").pop()} ${c.a[1]} to ${c.db.split("/").pop()} ${c.b[1]} is ${ST.cut.has(id) ? "cut" : "back"}.`);
    }
    if (ST.tool === "select") WIN.cable(c);
  }
  /* move the cable to its backup position: the port mapping says which port that is */
  function patch(c, on) {
    /* the same cable in its other position: it shares the end that does not move */
    const ends = [c.a.join("|"), c.b.join("|")];
    const same = [...net.cables.values()].filter((x) => x !== c && (ends.includes(x.a.join("|")) || ends.includes(x.b.join("|"))));
    if (on) {
      ST.patched.add(c.id);
      same.filter((x) => net.plugged(x)).forEach((x) => (x.backup ? ST.patched.delete(x.id) : ST.unplugged.add(x.id)));
    } else {
      ST.patched.delete(c.id);
      same.forEach((x) => ST.unplugged.delete(x.id));
    }
    changed(on ? `The cable is now on ${c.da.split("/").pop()} ${c.a[1]}. That port needs the same configuration on the real switch.` : "The cable is back on its normal port.");
  }

  /* ---- pointer */
  function pointer() {
    let drag = null,
      moved = false;
    const pts = new Map();
    svg.addEventListener("pointerdown", (ev) => {
      if (ev.button > 1) return;
      pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
      moved = false;
      const nd = ev.target.closest("[data-key]");
      drag = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y, key: nd && ST.tool === "select" ? nd.dataset.key : null };
      if (drag.key) {
        const it = items.get(drag.key);
        drag.ix = it.x;
        drag.iy = it.y;
      }
      cancelAnimationFrame(vt);
    });
    svg.addEventListener("pointermove", (ev) => {
      if (!pts.has(ev.pointerId)) return hover(ev);
      if (pts.size === 2) {
        const [[ax, ay], [bx, by]] = [...pts.values()];
        const d0 = Math.hypot(ax - bx, ay - by);
        pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
        const [[cx, cy], [dx, dy]] = [...pts.values()];
        zoomAt((cx + dx) / 2, (cy + dy) / 2, Math.hypot(cx - dx, cy - dy) / (d0 || 1));
        moved = true;
        return;
      }
      pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
      if (!drag) return;
      const dx = ev.clientX - drag.x,
        dy = ev.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) svg.setPointerCapture(ev.pointerId);
      moved = true;
      if (drag.key) {
        const it = items.get(drag.key);
        it.x = drag.ix + dx / view.k;
        it.y = drag.iy + dy / view.k;
        place(drag.key);
      } else setView(drag.vx + dx, drag.vy + dy, view.k);
    });
    const up = (ev) => {
      pts.delete(ev.pointerId);
      if (moved && drag && drag.key) {
        const it = items.get(drag.key);
        ST.layout[drag.key] = { x: Math.round(it.x), y: Math.round(it.y) };
        save();
      }
      drag = null;
    };
    svg.addEventListener("pointerup", up);
    svg.addEventListener("pointercancel", up);
    svg.addEventListener("click", (ev) => {
      if (moved) return;
      const p = ev.target.closest("[data-ev]");
      if (p) return WIN.pdu(+p.dataset.ev);
      const nd = ev.target.closest("[data-key]");
      if (nd) return clickItem(items.get(nd.dataset.key));
      const cb = ev.target.closest("[data-cable]");
      if (cb) return clickCable(cb.dataset.cable);
      const s = ev.target.closest("[data-site]");
      if (s && view.k < 0.42 && ST.tool === "select") return fitSite(s.dataset.site);
      ST.sel = null;
      ST.pick = null;
      paintState();
    });
    svg.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        zoomAt(ev.clientX, ev.clientY, Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0016)));
      },
      { passive: false }
    );
  }
  function zoomAt(cx, cy, f) {
    cancelAnimationFrame(vt);
    const r = svg.getBoundingClientRect(),
      px = cx - r.left,
      py = cy - r.top,
      k = Math.max(0.1, Math.min(3, view.k * f));
    setView(px - ((px - view.x) * k) / view.k, py - ((py - view.y) * k) / view.k, k);
  }
  const tip = () => root.querySelector("#smTip");
  function hover(ev) {
    const t = tip(),
      nd = ev.target.closest && ev.target.closest("[data-key]"),
      cb = ev.target.closest && ev.target.closest("[data-cable]");
    if (!nd && !cb) return (t.hidden = true);
    if (nd) {
      const it = items.get(nd.dataset.key),
        n = net.nodes.get(it.node);
      const st = net.downNodes.has(it.key) ? (ST.liveDown.has(it.key) && ST.live ? "down on the live network" : "powered off") : n && n.ha && !net.active(n.id) ? "HA standby" : "up";
      t.innerHTML = `<b>${h(it.ep ? it.ep.name : it.dev.name)}</b><code>${h(epIp(it.key) || "no address")}</code><span>${h(it.ep ? (it.ep.role || "host") + (it.ep.vlan != null ? " · VLAN " + it.ep.vlan : "") : KIND[it.dev.kind].label)} · ${st}</span>`;
    } else {
      const c = net.cables.get(cb.dataset.cable);
      const w = !net.plugged(c) ? "backup position, not connected" : net.cableUp(c) ? "up" : ST.cut.has(c.id) ? "cut" : "down";
      t.innerHTML = `<b>${h(c.da.split("/").pop())} ${h(c.a[1])}</b><b>${h(c.db.split("/").pop())} ${h(c.b[1])}</b><span>${h(c.role)}${c.label ? " · " + h(c.label) : ""} · ${w}</span>`;
    }
    t.hidden = false;
    const r = root.getBoundingClientRect();
    t.style.left = Math.min(ev.clientX - r.left + 14, r.width - t.offsetWidth - 8) + "px";
    t.style.top = Math.min(ev.clientY - r.top + 14, r.height - t.offsetHeight - 8) + "px";
  }

  /* ---- the arrangement is a convenience of this browser, nothing depends on it */
  const LKEY = "nettwin.sim.layout.v1";
  function save() {
    try {
      localStorage.setItem(LKEY, JSON.stringify(ST.layout));
    } catch (e) {}
  }
  function loadLayout() {
    try {
      ST.layout = JSON.parse(localStorage.getItem(LKEY) || "{}") || {};
    } catch (e) {
      ST.layout = {};
    }
  }

  /* ------------------------------------------------------------------ the page */
  function shell() {
    root = document.createElement("div");
    root.id = "sim";
    root.hidden = true;
    root.innerHTML = `
      <header class="sm-top">
        <div class="sm-name"><b>Packet simulator</b><span id="smState"></span></div>
        <div class="sm-seg" role="group" aria-label="Mode"><button type="button" data-run="rt">Realtime</button><button type="button" data-run="sim">Simulation</button></div>
        <div class="sm-find"><input id="smFind" type="search" autocomplete="off" spellcheck="false" placeholder="Find a device, host or IP" aria-label="Find a device, host or IP" /><div id="smHits" hidden></div></div>
        <div class="sm-tog">
          <button type="button" id="smLive" class="tg" title="Devices the monitor sees down are down here too">Live state</button>
          <button type="button" id="smCold" class="tg" title="Start with empty ARP and MAC tables, so ARP is part of the capture">Cold start</button>
          <button type="button" id="smLab" class="tg">Port labels</button>
          <button type="button" id="smBk" class="tg" title="The spare positions in the port mapping, where a cable can be moved">Backup cables</button>
        </div>
        <button type="button" id="smClose" class="sm-b">Close</button>
      </header>
      <aside class="sm-left" aria-label="Test a connection"><nav class="sm-tools" aria-label="Tools">${Object.keys(TOOLS)
        .map((k) => `<button type="button" data-tool="${k}" title="${TOOLS[k][1]}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="${TICON[k]}"/></svg><span>${TOOLS[k][0]}</span></button>`)
        .join("")}</nav><div id="smProbe" class="sm-scroll"></div></aside>
      <div class="sm-canvas">
        <svg id="smSvg" role="application" aria-label="Network canvas"><g id="smWorld"><g class="gs"></g><g class="gc"></g><g class="gn"></g><g class="gp"></g></g></svg>
        <div class="sm-zoom"><button type="button" data-z="in" aria-label="Zoom in">+</button><button type="button" data-z="out" aria-label="Zoom out">−</button><button type="button" data-z="fit">Fit</button></div>
        <p id="smChg" class="sm-chg" hidden><span></span><button type="button">Undo</button></p>
        <p id="smCap" class="sm-cap" aria-live="polite"></p>
      </div>
      <aside class="sm-side" aria-label="Simulation panel">
        <div class="sm-ctl">
          <button type="button" id="smBack">Back</button><button type="button" id="smPlay">Play</button><button type="button" id="smFwd">Forward</button>
          <label>Speed <input id="smSpeed" type="range" min="0" max="4" step="1" value="2" /></label>
        </div>
        <div class="sm-hd"><h2>Event list</h2><span id="smCaptured"></span><button type="button" id="smReset">Reset simulation</button></div>
        <div id="smEvWrap" class="sm-scroll"><table class="sm-t"><thead><tr><th>Time (s)</th><th>Last device</th><th>At device</th><th>Type</th><th></th></tr></thead><tbody id="smEv"></tbody></table>
          <p id="smEvEmpty" class="sm-empty">No events yet. Type a source and a destination on the left and press Check.</p></div>
        <div class="sm-filt"><span>Show</span>${TYPES.map((t) => `<label><input type="checkbox" data-type="${t}" checked /><i style="background:${TYPE_COL[t]}"></i>${t}</label>`).join("")}</div>
      </aside>
      <section class="sm-bottom" aria-label="PDU list">
        <div class="sm-hd"><h2>PDU list</h2><select id="smScen" aria-label="Scenario"></select><button type="button" id="smScNew">New scenario</button><button type="button" id="smScDel">Delete scenario</button><button type="button" id="smFireAll">Fire all</button></div>
        <div class="sm-scroll"><table class="sm-t"><thead><tr><th></th><th>Last status</th><th>Source</th><th>Destination</th><th>Type</th><th>Color</th><th>Time (s)</th><th>Periodic</th><th>Num</th><th>Reason</th><th></th></tr></thead><tbody id="smPdu"></tbody></table>
          <p id="smPduEmpty" class="sm-empty">PDUs you create are listed here with their result.</p></div>
      </section>
      <div id="smWins"></div>
      <div id="smTip" hidden></div>`;
    document.body.appendChild(root);
    svg = root.querySelector("#smSvg");
    world = root.querySelector("#smWorld");
    [gS, gC, gN, gP] = ["gs", "gc", "gn", "gp"].map((c) => world.querySelector("." + c));
    wire();
    pointer();
    root.querySelector("#smChg button").addEventListener("click", undoAll);
    PROBE.mount(root.querySelector("#smProbe"));
  }
  function wire() {
    const $r = (s) => root.querySelector(s),
      on = (s, e, f) => $r(s).addEventListener(e, f);
    root.querySelectorAll("[data-run]").forEach((b) => b.addEventListener("click", () => setRunMode(b.dataset.run)));
    root.querySelectorAll("[data-tool]").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));
    root.querySelectorAll("[data-z]").forEach((b) =>
      b.addEventListener("click", () => {
        const r = svg.getBoundingClientRect();
        if (b.dataset.z === "fit") return fitAll();
        zoomAt(r.left + r.width / 2, r.top + r.height / 2, b.dataset.z === "in" ? 1.35 : 1 / 1.35);
      })
    );
    on("#smFwd", "click", () => (stop(), forward()));
    on("#smBack", "click", back);
    on("#smPlay", "click", play);
    on("#smReset", "click", resetRun);
    on("#smSpeed", "input", (e) => (ST.speed = +e.target.value));
    on("#smClose", "click", close);
    const tog = (id, k, f) =>
      on(id, "click", () => {
        ST[k] = !ST[k];
        $r(id).setAttribute("aria-pressed", ST[k]);
        f && f();
      });
    tog("#smLive", "live", () => (readLive(), changed(ST.live ? "Devices the monitor sees down are down here too." : "Live state ignored: everything starts up.")));
    tog("#smCold", "cold", () => (resetRun(), changed(ST.cold ? "ARP and MAC tables are empty: the first packets have to resolve their neighbours." : "Tables are filled, as on a network that is carrying traffic.")));
    tog("#smLab", "labels", () => svg.classList.toggle("labels", ST.labels));
    tog("#smBk", "spare", () => svg.classList.toggle("spare", ST.spare));
    root.querySelectorAll("[data-type]").forEach((c) =>
      c.addEventListener("change", () => {
        c.checked ? ST.show.add(c.dataset.type) : ST.show.delete(c.dataset.type);
        renderEvents();
        trail();
        paintPdus(false);
      })
    );
    on("#smEv", "click", (ev) => {
      const b = ev.target.closest("[data-info]"),
        r = ev.target.closest("[data-ev]");
      if (!r) return;
      const e = run.events.find((x) => x.n === +r.dataset.ev);
      if (!e) return;
      stop();
      ST.selEv = e.n;
      ST.cursor = Math.max(ST.cursor, e.t);
      $r("#smEv")
        .querySelectorAll("tr")
        .forEach((x) => x.classList.toggle("on", +x.dataset.ev === e.n));
      const it = [...items.values()].find((i) => i.node === e.at);
      if (it) keepIn(it);
      caption(e);
      if (b) WIN.pdu(e.n);
    });
    on("#smPdu", "click", (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      const p = ST.pdus.find((x) => x.id === +(b.dataset.fire || b.dataset.edit || b.dataset.del || b.dataset["3d"]));
      if (!p) return;
      if (b.dataset.fire) fire(p);
      else if (b.dataset.edit) WIN.complex(p);
      else if (b.dataset["3d"]) to3d(p);
      else {
        ST.pdus.splice(ST.pdus.indexOf(p), 1);
        ST.pdus.forEach((x, i) => (x.num = i));
        renderPdus();
      }
    });
    on("#smFireAll", "click", () => ST.pdus.forEach(fire));
    on("#smScen", "change", (e) => {
      ST.scens[ST.scen].pdus = ST.pdus;
      ST.scen = +e.target.value;
      ST.pdus = ST.scens[ST.scen].pdus;
      resetRun();
    });
    on("#smScNew", "click", () => {
      ST.scens[ST.scen].pdus = ST.pdus;
      ST.scens.push({ name: "Scenario " + ST.scens.length, pdus: [] });
      ST.scen = ST.scens.length - 1;
      ST.pdus = ST.scens[ST.scen].pdus;
      renderScen();
      resetRun();
    });
    on("#smScDel", "click", () => {
      if (ST.scens.length === 1) ST.scens = [{ name: "Scenario 0", pdus: [] }];
      else ST.scens.splice(ST.scen, 1);
      ST.scen = Math.min(ST.scen, ST.scens.length - 1);
      ST.pdus = ST.scens[ST.scen].pdus;
      renderScen();
      resetRun();
    });
    /* find */
    const q = $r("#smFind"),
      hits = $r("#smHits");
    q.addEventListener("input", () => {
      const l = find(q.value, 9);
      hits.hidden = !l.length;
      hits.innerHTML = l.map((x) => `<button type="button" data-go="${h(x.key)}"><b>${h(x.name)}</b><code>${h(x.ip)}</code><span>${h(x.sub)}</span></button>`).join("");
    });
    q.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && hits.firstElementChild) hits.firstElementChild.click();
      if (e.key === "Escape") hits.hidden = true;
      e.stopPropagation();
    });
    hits.addEventListener("click", (e) => {
      const b = e.target.closest("[data-go]");
      if (!b) return;
      hits.hidden = true;
      const it = items.get(b.dataset.go);
      const r = svg.getBoundingClientRect();
      glide(r.width / 2 - it.x * 1.05, r.height / 2 - it.y * 1.05, 1.05);
      clickItem(it);
    });
    addEventListener("resize", () => ST.on && setView(view.x, view.y, view.k));
    document.addEventListener(
      "keydown",
      (e) => {
        if (!ST.on || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
        if (e.key === "ArrowRight" || e.key === " ") (e.preventDefault(), stop(), forward());
        else if (e.key === "ArrowLeft") (e.preventDefault(), back());
        else if (e.key === "Escape") {
          e.stopPropagation();
          if (!WIN.closeTop()) ST.tool !== "select" ? setTool("select") : close();
        }
      },
      true
    );
  }
  function find(s, max) {
    const t = String(s || "").trim().toLowerCase();
    if (t.length < 2) return [];
    const out = [];
    for (const it of items.values()) {
      const name = it.ep ? it.ep.name : it.dev.name,
        ip = epIp(it.key);
      const n = net.nodes.get(it.node);
      if (name.toLowerCase().includes(t) || (ip && ip.includes(t))) out.push({ key: it.key, node: it.node, name, ip: ip || "", sub: sites[it.site].title });
      else if (/^[\d.]{4,}$/.test(t) && n && it.key === n.id) for (const i of n.ifs.values()) if (i.ip && i.ip.startsWith(t)) out.push({ key: it.key, node: it.node, name, ip: i.ip, sub: `${i.id}, ${sites[it.site].title}` });
      for (const a of (n && n.kind === "host" && n.alias) || []) if (a.name.toLowerCase().includes(t) || a.ip.includes(t)) out.push({ key: it.key, node: it.node, name: a.name, ip: a.ip, sub: "virtual machine on " + name });
    }
    /* what was typed in full first, then what starts with it, then the rest; each in natural order */
    const rank = (x) => ((a, b) => (a === t || b === t ? 0 : a.startsWith(t) || b.startsWith(t) ? 1 : 2))(x.name.toLowerCase(), x.ip);
    return out
      .map((x) => [rank(x), x])
      .sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, "en", { numeric: true }) || a[1].ip.localeCompare(b[1].ip, "en", { numeric: true }))
      .slice(0, max)
      .map((x) => x[1]);
  }
  function setRunMode(m) {
    ST.mode = m;
    if (m === "rt" && run) {
      stop();
      run.drain();
      ST.cursor = lastTick();
      renderEvents();
      trail();
      renderPdus();
    }
    root.classList.toggle("rt", m === "rt");
    root.querySelectorAll("[data-run]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.run === m));
    say(m === "rt" ? "Realtime: a PDU runs to the end at once and shows its result." : "Simulation: every device is one step. Forward moves all PDUs one device on.");
  }

  /* ------------------------------------------------------------------ open, close, outside world */
  let opened = false;
  function open() {
    if (!root) {
      loadLayout();
      shell();
      readLive();
      rebuild();
      layout();
      draw();
      renderScen();
      renderEvents();
      renderPdus();
      for (const [id, k] of [["#smLive", "live"], ["#smCold", "cold"], ["#smLab", "labels"], ["#smBk", "spare"]]) root.querySelector(id).setAttribute("aria-pressed", ST[k]);
      controls();
    }
    ST.on = true;
    root.hidden = false;
    document.body.classList.add("sim-open");
    if (typeof closePanel === "function") closePanel();
    setTool("select");
    setRunMode(ST.mode);
    if (view.k === 0.3) {
      setView(0, 0, 0.29);
      requestAnimationFrame(fitAll);
    }
    syncCfg();
    const u = new URL(location.href);
    u.searchParams.set("view", "sim");
    history.replaceState(null, "", u);
    say("Type a source and a destination on the left, then press Check.");
    const q = u.searchParams;
    if (!opened && (q.get("from") || q.get("to"))) setTimeout(() => PROBE.fromUrl(q), 60);
    opened = true;
  }
  function close() {
    stop();
    ST.on = false;
    root.hidden = true;
    document.body.classList.remove("sim-open");
    const u = new URL(location.href);
    for (const k of ["view", "from", "to", "with"]) u.searchParams.delete(k);
    history.replaceState(null, "", u);
  }
  /* the console changed a configuration: the network is compiled again and the run goes on */
  let stale = false;
  function configChanged() {
    stale = true;
    if (ST.on) syncCfg();
  }
  function syncCfg() {
    if (!stale || !root) return;
    stale = false;
    rebuild(true);
    paintState();
    WIN.refresh();
    PROBE.again();
    say("The console configuration changed: routing and tunnels were worked out again.");
  }
  function liveChanged() {
    if (!root || !ST.live || !readLive()) return;
    if (ST.on) changed("The live network changed, so the simulated one did too.");
    else applyState();
  }
  function ensure() {
    if (!net) {
      readLive();
      rebuild();
    } else if (stale) {
      stale = false;
      rebuild(true);
    }
    return net;
  }
  function to3d(p) {
    close();
    if (window.PT) PT.show(p);
  }

  return {
    ST,
    E,
    open,
    close,
    ensure,
    configChanged,
    liveChanged,
    changed,
    rebuild,
    redraw: () => (draw(), trail(), paintPath(way)),
    test,
    playTest,
    itemOf,
    iconOf,
    paintPath,
    goto,
    asking,
    to3d,
    addPdu,
    fire,
    patch,
    find,
    clickItem,
    setTool,
    setRunMode,
    forward,
    play,
    back,
    resetRun,
    vrfFor,
    epIp,
    nodeName,
    fitSite,
    fitKeys,
    fitAll,
    say,
    items: () => items,
    net: () => net,
    run: () => run,
    root: () => root,
    notes: () => notes,
    PALETTE,
    TYPE_COL,
    isOpen: () => ST.on,
  };
})();
