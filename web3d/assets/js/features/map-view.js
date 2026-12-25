/* Map view: the network on a satellite map of the canal zone.
   The ground is map/tiles.js, the lines and ships are map/overlays.js; this file places the sites,
   their status, their links and the labels, and runs the view. */
"use strict";

const MAP = (() => {
  if (!window.CANAL) return null;
  const GS = window.VTS_GEO_SITES || {},
    PLACES = window.VTS_GEO_PLACES || [];
  const proj = (lat, lon, y) => GEO.v3(lat, lon, y);
  const ST_COL = {
    ok: 0x2fbf71,
    warn: 0xf0a020,
    bad: 0xe5383b,
    none: 0x94a3b3,
  };
  const ST_TXT = {
    ok: "All devices up",
    warn: "A host is down",
    bad: "Device down or at risk",
    none: "No live data",
  };
  const ST_RANK = { none: 0, ok: 1, warn: 2, bad: 3 };
  const Y = { flat: 0.012 };

  const ms = new THREE.Scene();
  ms.background = new THREE.Color(0xc4d3dd);
  ms.add(new THREE.HemisphereLight(0xffffff, 0xe6d9c0, 0.5));
  const SUN_DIR = new THREE.Vector3(-52, 78, 44); // the Egyptian sun stands in the south
  const sunM = new THREE.DirectionalLight(0xffffff, 0.68);
  sunM.position.copy(SUN_DIR);
  sunM.castShadow = true;
  sunM.shadow.mapSize.set(2048, 2048);
  sunM.shadow.bias = -0.0005;
  ms.add(sunM, sunM.target);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  Ground.aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  /* ------------------------------------------------------------ canal */
  const LL = (a) => a.map(([lon, lat]) => GEO.v3(lat, lon, Y.flat));
  const canalCurve = new THREE.CatmullRomCurve3(LL(window.CANAL.line), false, "centripetal");
  const newCurve = new THREE.CatmullRomCurve3(LL(window.CANAL.newChannel), false, "centripetal");
  const canalLine = new Ribbon(canalCurve.getSpacedPoints(420), { color: 0x8fe9ff, width: 1.5, casing: 1, opacity: 0, order: 1 });
  const newLine = new Ribbon(newCurve.getSpacedPoints(90), { color: 0x8fe9ff, width: 1, casing: 1, opacity: 0, order: 1 });
  ms.add(canalLine.mesh, newLine.mesh);

  // ships under way, for scale only: this is not AIS traffic
  const mships = [];
  const shipG = new THREE.Group();
  ms.add(shipG);
  for (let i = 0; i < (CALM ? 0 : 14); i++) {
    const m = SHIP(i);
    m.userData = { u: (i + 0.35) / 14, dir: i % 2 ? 1 : -1, v: 0.0007 + (i % 3) * 0.00012 };
    shipG.add(m);
    mships.push(m);
  }

  /* ------------------------------------------------------------ labels */
  const mlab = document.createElement("div");
  mlab.id = "mlabels";
  document.body.insertBefore(mlab, $("#tip"));
  // leader lines: the label sits clear of the marker and a hairline ties it back
  const lead = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  lead.id = "mlead";
  lead.setAttribute("aria-hidden", "true");
  mlab.appendChild(lead);
  const mLabels = [];
  function mLabel(cls, html, pos, prio, onClick, side, kind, mark) {
    const el = document.createElement(onClick ? "button" : "div");
    el.className = "ml " + cls;
    el.innerHTML = html;
    el.style.display = "none";
    if (onClick) {
      el.type = "button";
      el.addEventListener("click", onClick);
    }
    mlab.appendChild(el);
    const L = {
      el,
      pos,
      prio,
      side: side || 0,
      w: 0,
      h: 0,
      vis: false,
      kind: kind || "place",
      mark: mark || null,
      seq: mLabels.length,
      line: null,
    };
    if (L.kind === "site") {
      L.line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      lead.appendChild(L.line);
    }
    mLabels.push(L);
    return L;
  }
  for (const p of PLACES)
    mLabel(
      p.water
        ? "ml-water" + (p.small ? " ml-small" : "")
        : p.region
          ? "ml-region"
          : p.minor
            ? "ml-town ml-minor"
            : "ml-town",
      esc(p.name),
      proj(p.lat, p.lon, 0),
      p.water ? 1 : p.region ? 1 : p.minor ? 2 : 3,
      null,
      0,
      "place",
    ).small = !!(p.small || p.minor);
  for (const [km, lon, lat] of window.CANAL.km) {
    const L = mLabel("ml-km", `<i></i>km ${km}`, proj(lat, lon, 0), 0.5, null, 0, "km");
    L.km = km;
  }
  const ICON = {
    radar: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14.5V8M5.2 14.5 8 8l2.8 6.5M3 6.2 13 3.8" /><circle cx="8" cy="5" r="1.1" /></svg>`,
    dc: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3h10v4H3zM3 9h10v4H3zM5.3 5h.01M5.3 11h.01M8 5h3M8 11h3" /></svg>`,
    cc: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v7h-11zM6 13.5h4M8 10.5v3" /></svg>`,
    office: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 13.5V3h6v10.5M9.5 7h3v6.5M5.5 5.5h2M5.5 8h2M5.5 10.5h2M2.5 13.5h11" /></svg>`,
  };

  /* ------------------------------------------------------------ site models */
  const STD = (c, o) =>
    new THREE.MeshStandardMaterial(
      Object.assign({ color: c, roughness: 0.6, metalness: 0.1 }, o),
    );
  const MT = {
    steel: STD(0xa9b2bb, { metalness: 0.55, roughness: 0.4 }),
    white: STD(0xf4f5f6, { roughness: 0.5 }),
    dark: STD(0x2b3440, { roughness: 0.5 }),
    grey: STD(0x8c949c),
    concrete: STD(0xc9ccce, { roughness: 0.9 }),
    glass: STD(0x3d5f7a, { metalness: 0.3, roughness: 0.15 }),
    fence: new THREE.LineBasicMaterial({ color: 0x8c949c }),
  };
  const UNIT_CYL = new THREE.CylinderGeometry(1, 1, 1, 6);
  const UP = new THREE.Vector3(0, 1, 0);
  function beam(g, a, b, r, m) {
    const d = new THREE.Vector3().subVectors(b, a),
      len = d.length();
    const o = new THREE.Mesh(UNIT_CYL, m || MT.steel);
    o.scale.set(r, len, r);
    o.position.copy(a).addScaledVector(d, 0.5);
    o.quaternion.setFromUnitVectors(UP, d.normalize());
    o.castShadow = true;
    g.add(o);
    return o;
  }
  function box(g, w, h, d, m, x, y, z) {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x || 0, y || 0, z || 0);
    o.castShadow = true;
    o.receiveShadow = true;
    g.add(o);
    return o;
  }
  function fence(g, w, d, ox, oz) {
    const pos = [],
      hw = w / 2,
      hd = d / 2,
      H = 0.42;
    const corners = [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ];
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i],
        [bx, bz] = corners[(i + 1) % 4];
      for (const y of [0.12, H]) pos.push(ax, y, az, bx, y, bz);
      const n = Math.max(2, Math.round(Math.hypot(bx - ax, bz - az) / 0.6));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        pos.push(
          ax + (bx - ax) * t,
          0.06,
          az + (bz - az) * t,
          ax + (bx - ax) * t,
          H,
          az + (bz - az) * t,
        );
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    const f = new THREE.LineSegments(geo, MT.fence);
    f.position.set(ox || 0, 0, oz || 0);
    g.add(f);
  }
  // a VTS radar site: lattice tower, platform with railing, turning unit,
  // slotted-waveguide antenna, equipment shelter and a fenced pad
  function radarModel(M) {
    const g = new THREE.Group(),
      H = 5.2,
      b0 = 0.72,
      b1 = 0.3,
      seg = 5;
    box(g, 4.4, 0.06, 3.4, MT.concrete, 0.55, 0.03, 0.25);
    fence(g, 4.4, 3.4, 0.55, 0.25);
    const at = (h, sx, sz) => {
      const b = b0 + (b1 - b0) * (h / H);
      return new THREE.Vector3(sx * b, h + 0.1, sz * b);
    };
    const C4 = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    for (const [sx, sz] of C4) beam(g, at(0, sx, sz), at(H, sx, sz), 0.055);
    for (let i = 0; i <= seg; i++) {
      const h = (H * i) / seg;
      for (let k = 0; k < 4; k++) {
        const [ax, az] = C4[k],
          [bx, bz] = C4[(k + 1) % 4];
        beam(g, at(h, ax, az), at(h, bx, bz), 0.03);
        if (i < seg) {
          const h2 = (H * (i + 1)) / seg;
          beam(g, at(h, ax, az), at(h2, bx, bz), 0.022);
          beam(g, at(h, bx, bz), at(h2, ax, az), 0.022);
        }
      }
    }
    // platform and railing
    box(g, 1.25, 0.07, 1.25, MT.grey, 0, H + 0.14, 0);
    const r = 0.6;
    for (const [sx, sz] of C4)
      beam(
        g,
        new THREE.Vector3(sx * r, H + 0.17, sz * r),
        new THREE.Vector3(sx * r, H + 0.55, sz * r),
        0.018,
      );
    for (let k = 0; k < 4; k++) {
      const [ax, az] = C4[k],
        [bx, bz] = C4[(k + 1) % 4];
      beam(
        g,
        new THREE.Vector3(ax * r, H + 0.55, az * r),
        new THREE.Vector3(bx * r, H + 0.55, bz * r),
        0.016,
      );
    }
    // turning unit
    const ped = new THREE.Mesh(
      new THREE.CylinderGeometry(0.2, 0.24, 0.42, 16),
      MT.white,
    );
    ped.position.y = H + 0.39;
    ped.castShadow = true;
    g.add(ped);
    box(g, 0.5, 0.28, 0.4, MT.white, 0, H + 0.68, 0);
    // rotating antenna: white radiating face, dark waveguide behind, end caps
    const head = new THREE.Group();
    head.position.y = H + 0.92;
    box(head, 0.16, 0.16, 0.16, MT.dark, 0, -0.08, 0);
    const ant = new THREE.Group();
    ant.rotation.x = -0.12;
    box(ant, 4.4, 0.38, 0.1, MT.white, 0, 0.12, 0.06);
    box(ant, 4.4, 0.12, 0.16, MT.dark, 0, 0.04, -0.08);
    box(ant, 0.08, 0.42, 0.2, MT.dark, 2.22, 0.12, 0);
    box(ant, 0.08, 0.42, 0.2, MT.dark, -2.22, 0.12, 0);
    head.add(ant);
    head.rotation.y = Math.random() * Math.PI * 2;
    g.add(head);
    // equipment shelter with an AC unit and a door
    box(g, 1.5, 0.95, 1.05, MT.white, 1.45, 0.58, 0.95);
    box(g, 1.62, 0.07, 1.17, MT.grey, 1.45, 1.09, 0.95);
    box(g, 0.32, 0.6, 0.02, MT.dark, 1.15, 0.42, 1.485);
    box(g, 0.36, 0.3, 0.16, MT.grey, 1.85, 0.6, 1.56);
    // status beacon on the mast
    const beacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 12, 8),
      new THREE.MeshBasicMaterial({ color: ST_COL.none }),
    );
    beacon.position.y = H + 0.58;
    beacon.position.x = 0.5;
    g.add(beacon);
    M.head = head;
    M.beacon = beacon;
    M.top = H + 1.3;
    M.foot = 2.6;
    return g;
  }
  // facade texture: storeys of window bands
  const facade = (() => {
    const cv = document.createElement("canvas");
    cv.width = 128;
    cv.height = 128;
    const c = cv.getContext("2d");
    c.fillStyle = "#eef0f2";
    c.fillRect(0, 0, 128, 128);
    for (let f = 0; f < 4; f++) {
      c.fillStyle = "#4b6a84";
      c.fillRect(0, 10 + f * 32, 128, 13);
      c.fillStyle = "#dfe3e7";
      for (let x = 0; x < 128; x += 16) c.fillRect(x, 10 + f * 32, 2, 13);
    }
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  })();
  function buildingModel(M) {
    const g = new THREE.Group(),
      k = M.key;
    const dc = /^DC-/.test(k),
      cc = /^CC-/.test(k),
      ext = /^X-/.test(k);
    if (ext) {
      box(g, 3.2, 0.1, 2.6, MT.concrete, 0, 0.05, 0);
      box(g, 2.4, 1.1, 1.6, STD(0xc8b9a6), 0, 0.65, 0);
      box(g, 2.5, 0.08, 1.7, MT.grey, 0, 1.24, 0);
      M.top = 1.4;
      M.foot = 1.8;
      return g;
    }
    const w = dc ? 4.2 : cc ? 3.4 : 2.4,
      h = dc ? 2.6 : cc ? 2.0 : 1.5,
      d = dc ? 3.0 : cc ? 2.6 : 1.9;
    box(g, w + 1.4, 0.1, d + 1.4, MT.concrete, 0, 0.05, 0);
    const mats = [0, 1, 2, 3, 4, 5].map((i) => {
      if (i === 2 || i === 3) return MT.white;
      const t = facade.clone();
      t.needsUpdate = true;
      t.repeat.set((i < 2 ? d : w) / 1.4, h / 1.6);
      return STD(0xffffff, { map: t, roughness: 0.4 });
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mats);
    body.position.y = 0.1 + h / 2;
    body.castShadow = body.receiveShadow = true;
    g.add(body);
    // site-coloured band under the roof line
    box(g, w + 0.04, 0.16, d + 0.04, STD(M.s.c), 0, 0.1 + h - 0.12, 0);
    box(g, w + 0.1, 0.08, d + 0.1, MT.grey, 0, 0.14 + h, 0);
    if (dc) {
      for (let i = 0; i < 3; i++)
        box(g, 0.55, 0.32, 0.7, MT.grey, -1.2 + i * 1.0, h + 0.34, -0.6);
      box(g, 1.2, 0.5, 0.8, MT.white, 1.1, h + 0.43, 0.7);
      beam(
        g,
        new THREE.Vector3(-1.6, h + 0.18, 1.0),
        new THREE.Vector3(-1.6, h + 1.4, 1.0),
        0.03,
      );
      M.top = h + 1.5;
    } else if (cc) {
      // VTS control centre: a short tower with a glazed operations room
      const tw = new THREE.Mesh(
        new THREE.CylinderGeometry(0.55, 0.65, 1.6, 16),
        MT.white,
      );
      tw.position.set(0.7, h + 0.9, 0.2);
      tw.castShadow = true;
      g.add(tw);
      const cab = new THREE.Mesh(
        new THREE.CylinderGeometry(0.95, 0.75, 0.6, 16),
        MT.glass,
      );
      cab.position.set(0.7, h + 2.0, 0.2);
      cab.castShadow = true;
      g.add(cab);
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(1.0, 1.0, 0.1, 16),
        MT.grey,
      );
      cap.position.set(0.7, h + 2.35, 0.2);
      g.add(cap);
      M.top = h + 2.5;
    } else {
      box(g, 0.5, 0.3, 0.5, MT.grey, -0.5, h + 0.33, 0);
      M.top = h + 0.5;
    }
    M.foot = Math.max(w, d) / 2 + 0.7;
    return g;
  }

  // radar sweep on the ground: a fading trail behind the beam, 10 km radius
  const sweepTex = (() => {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 512;
    const c = cv.getContext("2d");
    const gr = c.createConicGradient(Math.PI / 2, 256, 256);
    for (let i = 0; i <= 24; i++) gr.addColorStop((i / 24) * 0.3, `rgba(140,238,255,${(0.42 * Math.pow(1 - i / 24, 2.4)).toFixed(3)})`);
    gr.addColorStop(1, "rgba(140,238,255,0)");
    c.fillStyle = gr;
    c.beginPath();
    c.arc(256, 256, 255, 0, Math.PI * 2);
    c.fill();
    // it thins out towards the edge of the range
    const rd = c.createRadialGradient(256, 256, 20, 256, 256, 255);
    rd.addColorStop(0, "rgba(0,0,0,1)");
    rd.addColorStop(0.55, "rgba(0,0,0,0.75)");
    rd.addColorStop(1, "rgba(0,0,0,0.05)");
    c.globalCompositeOperation = "destination-in";
    c.fillStyle = rd;
    c.fillRect(0, 0, 512, 512);
    return new THREE.CanvasTexture(cv);
  })();
  const sweepGeo = new THREE.CircleGeometry(10, 96);
  const rangeG = new THREE.Group();
  rangeG.visible = false;
  ms.add(rangeG);
  const circle = (r, n) =>
    Array.from({ length: n + 1 }, (_, i) => new THREE.Vector3(Math.cos((i / n) * 2 * Math.PI) * r, 0, Math.sin((i / n) * 2 * Math.PI) * r));

  const marks = {};
  const pickM = [];
  const isRadar = (k) => !!(GS[k] && GS[k].radar);
  const kindOf = (k) => (isRadar(k) ? "radar" : /^DC-/.test(k) ? "dc" : /^CC-/.test(k) ? "cc" : "office");
  for (const k in GS) {
    const s = sites[k];
    if (!s) continue;
    const gs = GS[k];
    const M = { key: k, s, gs, pos: proj(gs.lat, gs.lon, 0), home: { lat: gs.lat, lon: gs.lon }, mapSite: true, status: "none", scale: 1 };
    const grp = new THREE.Group();
    const model = isRadar(k) ? radarModel(M) : buildingModel(M);
    if (s.ghost)
      model.traverse((o) => {
        if (o.material && !Array.isArray(o.material)) {
          o.material = o.material.clone();
          o.material.transparent = true;
          o.material.opacity = 0.4;
        }
        o.castShadow = false;
      });
    grp.add(model);
    const hitM = new THREE.Mesh(
      new THREE.CylinderGeometry(M.foot, M.foot, M.top, 10),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitM.position.y = M.top / 2;
    hitM.userData.obj = M;
    grp.add(hitM);
    pickM.push(hitM);
    ms.add(grp);
    Object.assign(M, { grp, r: M.foot });
    // status ring on the ground, a crisp line at any zoom
    M.ring = new Ribbon(circle(M.foot + 0.45, 72), { color: ST_COL.none, width: 1.6, casing: 1, opacity: 0.95, order: 3 });
    grp.add(M.ring.mesh);
    if (isRadar(k) && !s.ghost) {
      const sw = new THREE.Group();
      const disc = new THREE.Mesh(
        sweepGeo,
        new THREE.MeshBasicMaterial({ map: sweepTex, transparent: true, depthWrite: false, depthTest: false }),
      );
      disc.rotation.x = -Math.PI / 2;
      disc.renderOrder = 1;
      sw.add(disc);
      ms.add(sw);
      M.sweep = sw;
      M.disc = disc;
      M.range = new Ribbon(circle(10, 120), { color: 0x9ff0ff, width: 0.8, opacity: 0.75, order: 1 });
      rangeG.add(M.range.mesh);
    }
    const kind = (M.kind = kindOf(k));
    M.label = mLabel(
      "ml-site ml-" + kind,
      `<span>${esc(s.title)}</span><b hidden></b>`,
      new THREE.Vector3(),
      kind === "dc" ? 9 : kind === "cc" ? 7 : kind === "radar" ? 6 : 4,
      () => pick(M),
      gs.bank === "E" ? 1 : -1,
      "site",
      M,
    );
    M.more = M.label.el.querySelector("b");
    // the marker seen from afar, in place of the model
    M.pin = document.createElement("button");
    M.pin.type = "button";
    M.pin.className = "mk mk-" + kind + (s.ghost ? " mk-ghost" : "");
    M.pin.innerHTML = ICON[kind];
    M.pin.style.display = "none";
    M.pin.setAttribute("aria-label", s.title);
    M.pin.addEventListener("click", () => pick(M));
    M.pin.addEventListener("pointerenter", () => hover(M));
    M.pin.addEventListener("pointerleave", () => hover(null));
    mlab.appendChild(M.pin);
    marks[k] = M;
    place(M, gs.lat, gs.lon);
  }
  function place(M, lat, lon) {
    M.gs.lat = lat;
    M.gs.lon = lon;
    M.pos = proj(lat, lon, 0);
    M.pos.y = RELIEF.heightAt(M.pos.x, M.pos.z);
    M.grp.position.copy(M.pos);
    M.label.pos.copy(M.pos);
    if (M.sweep) {
      M.sweep.position.set(M.pos.x, M.pos.y + Y.flat, M.pos.z);
      M.range.mesh.position.copy(M.sweep.position);
    }
  }
  // positions set by an admin on this server win over the ones in data/geo-sites.js
  function applyPositions(list) {
    for (const k in marks) {
      const M = marks[k],
        p = (list || {})[k];
      M.gs.exact = !!p || M.exact0;
      place(M, p ? p.lat : M.home.lat, p ? p.lon : M.home.lon);
    }
    buildWan();
  }
  for (const k in marks) marks[k].exact0 = !!marks[k].gs.exact;

  /* ------------------------------------------------------------ WAN links */
  const wanG = new THREE.Group();
  ms.add(wanG);
  let wanLines = [];
  const WCOL = { mpls: 0xffb020, p1: 0xb98cff, mgmt: 0x4cc3f0, fw: 0xff6b5e };
  function buildWan() {
    for (const w of wanLines) {
      wanG.remove(w.rib.mesh);
      w.rib.dispose();
    }
    wanLines = [];
    const byKey = {};
    for (const L of links) {
      if (!L.inter || L.backup) continue;
      const A = marks[L.a.site.key],
        B = marks[L.b.site.key];
      if (!A || !B) continue;
      const key = [A.key, B.key].sort().join("|") + "|" + L.cls;
      if (byKey[key]) {
        byKey[key].links.push(L);
        continue;
      }
      // from the branch towards the data center, so the pulse runs the way the traffic goes
      const up = /^DC-/.test(A.key) && !/^DC-/.test(B.key) ? [B, A] : [A, B];
      const a = up[0].pos.clone(),
        b = up[1].pos.clone();
      const dist = a.distanceTo(b);
      // the sites stand in one line along the canal: the two transports bow to either side of it
      const off = L.cls === "p1" ? -1 : L.cls === "mpls" ? 1 : 0.35;
      const dir = b.clone().sub(a).setY(0).normalize();
      const nrm = new THREE.Vector3(-dir.z, 0, dir.x);
      if (nrm.x < 0) nrm.negate();
      const mid = a.clone().lerp(b, 0.5).addScaledVector(nrm, off * (1.5 + dist * 0.3));
      mid.y += 0.6 + dist * 0.16;
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const rib = new Ribbon(curve.getPoints(56), {
        color: WCOL[L.cls] || 0xd5e2ee,
        width: 1.5,
        casing: 0.6,
        opacity: 0,
        flow: REDUCED ? 0 : 1,
        order: 4,
      });
      wanG.add(rib.mesh);
      byKey[key] = { key, rib, links: [L], cls: L.cls, a: A.key, b: B.key, now: 0, down: false };
      wanLines.push(byKey[key]);
    }
    paintWan();
  }
  function paintWan() {
    for (const w of wanLines) {
      w.down = !!LV.st && w.links.every((L) => linkDown(L));
      w.rib.color = w.down ? ST_COL.bad : WCOL[w.cls] || 0xd5e2ee;
      w.rib.flow = w.down || REDUCED ? 0 : 1;
    }
  }

  /* ------------------------------------------------------------ status */
  function siteStatus(s) {
    if (!LV.st) return "none";
    const sim = typeof SIMOV !== "undefined" ? SIMOV : null;
    let known = false,
      bad = false,
      warn = false;
    for (const d of s.devices) {
      if (d.ghost || d.kind === "ext" || d.kind === "ctrl") continue;
      const x = live(d.name);
      if (!x) continue;
      known = true;
      if (x.status === "down" || x.status === "unreachable") bad = true;
      // a device the console's change set cuts off reads the same on the map as on the chart
      if (sim && sim.devices.has(d.name)) bad = true;
    }
    for (const e of s.endpoints) {
      const h = hostState(e);
      if (!h) continue;
      known = true;
      if (h === "down") warn = true;
      if (sim && sim.hosts.has(e.name + "|" + (e.ip || ""))) warn = true;
    }
    const risk = RISK.level(s.key); // what Zabbix reports there
    if (risk >= 3) bad = true;
    else if (risk) warn = true;
    return bad ? "bad" : warn ? "warn" : known ? "ok" : "none";
  }
  const flag = (el, n) => (n ? (el.dataset.risk = n) : delete el.dataset.risk);
  function statusText(M) {
    const n = RISK.count(M.s.key);
    if (!n) return M.status === "bad" ? "A device is down" : ST_TXT[M.status];
    const down = M.s.devices.some((d) => ["down", "unreachable"].includes((live(d.name) || {}).status));
    return `${n} risk${n > 1 ? "s" : ""} from Zabbix${down ? ", a device is down" : ""}`;
  }
  /* is this site touched by the console's change set (as opposed to a live alarm)? */
  function siteSim(s) {
    const sim = typeof SIMOV !== "undefined" ? SIMOV : null;
    if (!sim) return false;
    if (s.devices.some((d) => sim.devices.has(d.name))) return true;
    return s.endpoints.some((e) => sim.hosts.has(e.name + "|" + (e.ip || "")));
  }
  const railBtn = {};
  document.querySelectorAll("#sites button").forEach((b) => (railBtn[b.dataset.site] = b));
  function refresh() {
    for (const k in railBtn) {
      railBtn[k].dataset.st = sites[k].ghost ? "none" : siteStatus(sites[k]);
      flag(railBtn[k], RISK.count(k));
    }
    for (const k in marks) {
      const M = marks[k],
        st = siteStatus(M.s);
      M.status = st;
      M.ring.color = ST_COL[st];
      if (M.beacon) M.beacon.material.color.setHex(ST_COL[st]);
      M.label.el.dataset.st = st;
      M.risk = RISK.count(k);
      if (!M.group || M.group.length < 2) flag(M.label.el, M.risk);
      if (siteSim(M.s)) M.label.el.dataset.sim = "1";
      else delete M.label.el.dataset.sim;
    }
    paintWan();
    if (state.active && state.openKey && panel.classList.contains("open")) {
      const top = pbody.scrollTop;
      renderSiteMap(sites[state.openKey]);
      pbody.scrollTop = top;
    }
  }

  /* ------------------------------------------------------------ panel */
  const KIND_ORDER = ["router", "fw", "usw", "asw", "ctrl", "ghost", "ext"];
  const KIND_HEAD = {
    router: "Routers",
    fw: "Firewalls",
    usw: "Underlay switches",
    asw: "Access switches",
    ctrl: "SD-WAN controllers",
    ghost: "Not documented yet",
    ext: "External",
  };
  const STX2 = {
    up: "Up",
    down: "Down",
    unreachable: "Unreachable",
    unknown: "Unknown",
  };
  // what a host is, from its IP-list entry
  function infraGroup(r, name) {
    const t = (r.comp || "") + " " + (r.desc || "") + " " + name;
    if (/transceiver/i.test(t)) return "Radar transceivers";
    if (/extractor|tracker|RIU/i.test(t)) return "Radar processing (RIU)";
    if (/power switch|RPS/i.test(t)) return "Power";
    if (/\bUPS\b/i.test(t)) return "Power";
    if (/scada/i.test(t)) return "SCADA";
    if (/cctv|camera|nvr|milestone/i.test(t)) return "CCTV";
    if (/ilo|idrac/i.test(t)) return "Server management (iLO)";
    if (/vmware|esxi|vcenter/i.test(t)) return "Virtualisation";
    if (/storage|san|msa/i.test(t)) return "Storage";
    if (/veeam|backup/i.test(t)) return "Backup";
    if (/display|traffic display/i.test(t)) return "Operator workstations";
    if (/service pc|laptop/i.test(t)) return "Service PC";
    if (r.type === "Virtual") return "Servers (VM)";
    return "Other equipment";
  }
  function devRow(d) {
    const x = live(d.name),
      st = x ? x.status : null;
    const dot =
      st === "up"
        ? ST_COL.ok
        : st === "down" || st === "unreachable"
          ? ST_COL.bad
          : ST_COL.none;
    const model = d.hw && d.hw.model ? d.hw.model.split(" ")[0] : "";
    return `<button type="button" class="mrow" data-dev="${esc(d.name)}" style="--c:${css(KIND[d.kind].color)};--st:${css(dot)}">
      <i></i><span class="n">${esc(d.name)}</span><span class="m">${esc(model)}</span><code>${esc(d.ip || "")}</code><span class="s">${esc(st ? STX2[st] || st : "")}</span></button>`;
  }
  function hostRow(name, r, s) {
    const e = s.epMap[name];
    const h = e
      ? hostState(e)
      : LV.hostIdx
        ? (LV.hostIdx.get(name + "|" + r.ip) || LV.hostIdx.get(name) || {})
            .status
        : null;
    const dot =
      h === "up"
        ? ST_COL.ok
        : h === "down"
          ? ST_COL.bad
          : h === "cut"
            ? 0xb8c2cc
            : ST_COL.none;
    const what = r.comp || r.desc || "";
    const tag = e ? `button type="button" data-mep="${esc(name)}"` : "div";
    return `<${tag} class="mrow mhost" style="--st:${css(dot)}"><i></i><span class="n">${esc(name)}</span><span class="m">${esc(what)}</span><code>${esc(r.ip || "")}</code><span class="s">${esc(h ? (h === "cut" ? "Behind a down device" : STX2[h] || h) : "")}</span></${e ? "button" : "div"}>`;
  }
  function renderSiteMap(s) {
    const M = marks[s.key],
      gs = GS[s.key] || {};
    const kind = isRadar(s.key)
      ? "Radar site"
      : /^DC-/.test(s.key)
        ? "Data center"
        : /^X-/.test(s.key)
          ? "External system"
          : s.grp;
    const where = [
      gs.town || "",
      gs.km != null
        ? `canal km ${gs.km}${gs.bank ? " · " + (gs.bank === "E" ? "east" : "west") + " bank" : ""}`
        : "",
      `${gs.lat.toFixed(4)}, ${gs.lon.toFixed(4)}`,
    ]
      .filter(Boolean)
      .join(" · ");
    head(kind, s.title, "", s.c, esc(where));
    phead.insertAdjacentHTML(
      "beforeend",
      `<div class="mstat" style="--st:${css(ST_COL[M.status])}"><i></i>${esc(statusText(M))}</div>
       ${gs.exact ? "" : `<p class="mnote">This position is approximate${LV.me && LV.me.role === "admin" ? ". Set the exact spot on the map." : "."}</p>`}
       <div class="mact"><button type="button" class="go" data-min="${esc(s.key)}">Open site topology</button>${
         LV.me && LV.me.role === "admin" ? `<button type="button" data-mpos="${esc(s.key)}">Set position</button>` : ""
       }<a href="https://www.google.com/maps?q=${gs.lat},${gs.lon}" target="_blank" rel="noopener">Google Maps</a></div>`,
    );
    const byKind = {};
    for (const d of s.devices)
      (byKind[d.ghost ? "ghost" : d.kind] =
        byKind[d.ghost ? "ghost" : d.kind] || []).push(d);
    let html = "";
    const risks = ZBX.of(s.key).sort((a, b) => b.level - a.level);
    if (risks.length)
      html += `<div class="sec mrisk"><h4>Risks from Zabbix (${risks.length})</h4>${risks
        .map((p) => `<div class="zx-row ${p.level >= 3 ? "" : "low"}">${ZBX.SIGN}<div><b dir="auto">${esc(p.name)}</b><span>${esc(ZBX.where(p))}. ${esc(ZBX.word(p))}, since ${esc(ZBX.clock(p.since))}${p.opdata ? ". " + esc(p.opdata) : ""}${p.acked ? ". Acknowledged" : ""}</span>${p.objs.length ? `<div class="zx-a"><button type="button" data-mrisk="${esc(p.id)}">Show it</button></div>` : ""}</div></div>`)
        .join("")}</div>`;
    for (const k of KIND_ORDER)
      if (byKind[k])
        html += `<div class="sec"><h4>${KIND_HEAD[k]} (${byKind[k].length})</h4><div class="mlist">${byKind[k].map(devRow).join("")}</div></div>`;
    if (!s.devices.length)
      html += `<div class="sec"><p class="mnote">No network devices documented for this site yet.</p></div>`;
    // equipment from the IP list, grouped by what it is
    const rows = Object.entries(DATA.ip).filter(
      ([n, r]) => r.site === s.key && !devs[n],
    );
    const named = new Set(rows.map(([n]) => n));
    for (const e of s.endpoints)
      if (!named.has(e.name) && !devs[e.name])
        rows.push([e.name, { ip: e.ip, comp: e.role || "", site: s.key }]);
    if (rows.length) {
      const grp = {};
      for (const [n, r] of rows)
        (grp[infraGroup(r, n)] = grp[infraGroup(r, n)] || []).push([n, r]);
      const order = Object.keys(grp).sort(
        (a, b) =>
          (a === "Other equipment") - (b === "Other equipment") ||
          a.localeCompare(b),
      );
      html += `<div class="sec"><h4>Site equipment (${rows.length})</h4>${order
        .map((g) => {
          const list = grp[g].sort((a, b) =>
            String(a[1].ip).localeCompare(String(b[1].ip), undefined, {
              numeric: true,
            }),
          );
          const body = list.map(([n, r]) => hostRow(n, r, s)).join("");
          return list.length > 8
            ? `<details class="mgrp"><summary>${esc(g)} <b>${list.length}</b></summary><div class="mlist">${body}</div></details>`
            : `<div class="mgrp"><h5>${esc(g)}</h5><div class="mlist">${body}</div></div>`;
        })
        .join("")}</div>`;
    }
    pbody.innerHTML = html;
  }

  /* ------------------------------------------------------------ view state */
  const store = {
    get(k, d) {
      try {
        return localStorage.getItem("nettwin.map." + k) || d;
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem("nettwin.map." + k, v);
      } catch (e) {
        /* private window: the choice lasts until the page closes */
      }
    },
  };
  const state = {
    active: false,
    openKey: null,
    hoverKey: null,
    net: null,
    cam: null,
    info: null,
    style: "terrain",
    rangeOn: false,
    wanOn: store.get("links", "1") === "1",
    shipsOn: store.get("ships", "1") === "1",
    edit: null,
  };
  let ground = null;

  // north up, the whole canal between Port Said and Suez filling the height of the window
  const BAR = 54;
  function homeView() {
    const h = Math.max(320, innerHeight - BAR - 60);
    const dist = Math.min(330, ((176 / 0.849) * innerHeight) / h);
    const tgt = new THREE.Vector3(9, 0, -4); // a little north, so the top bar covers sea
    return { pos: tgt.clone().add(new THREE.Vector3(0, 0.9, 0.436).multiplyScalar(dist)), tgt };
  }
  function siteView3(M, k) {
    const dist = (k || 1) * (M.kind === "dc" || M.kind === "cc" ? 9 : 8);
    const tgt = new THREE.Vector3(M.pos.x, M.pos.y + 0.02 * dist, M.pos.z);
    return { pos: tgt.clone().add(new THREE.Vector3(0.18, 0.66, 0.73).normalize().multiplyScalar(dist)), tgt };
  }

  const sel = new Ribbon(circle(1, 90), { color: 0xffffff, width: 1.4, casing: 1.2, opacity: 0, order: 3 });
  ms.add(sel.mesh);

  function mark(s) {
    document.querySelectorAll("#sites button").forEach((b) => b.classList.toggle("on", !!s && b.dataset.site === s.key));
  }
  function openSite(s, opts) {
    const M = marks[s.key];
    if (!M) return false;
    state.openKey = s.key;
    current = null;
    panel.classList.add("open");
    $("#hint").style.opacity = 0;
    $("#results").style.display = "none";
    $("#rail").classList.remove("open");
    mark(s);
    renderSiteMap(s);
    pbody.scrollTop = 0;
    if (!(opts && opts.stay)) {
      const v = siteView3(M);
      startTween(v.pos, v.tgt, 1700);
    }
    return true;
  }
  // a click on a marker: a group opens up first, a single site is flown to
  function pick(M) {
    if (state.edit) return;
    if (M.group && M.group.length > 1 && state.openKey !== M.key) {
      let r = 1;
      const c = new THREE.Vector3();
      M.group.forEach((q) => c.add(q.pos));
      c.multiplyScalar(1 / M.group.length);
      M.group.forEach((q) => (r = Math.max(r, q.pos.distanceTo(c))));
      const d = Math.max(16, r * 4.2);
      startTween(c.clone().add(new THREE.Vector3(0, 0.86, 0.5).normalize().multiplyScalar(d)), c, 1300);
      return;
    }
    if (state.openKey === M.key && panel.classList.contains("open") && !M.pinned) return enterFromMap(M.s);
    openSite(M.s);
  }
  let enterFromMap = () => {};
  function hover(M) {
    state.hoverKey = M ? M.key : null;
  }
  // fly the camera into a site's tower or building, for the hand-over to the site view
  function dive(s, dur) {
    const M = marks[s.key];
    if (!M) return false;
    closeSite();
    const t = new THREE.Vector3(M.pos.x, M.pos.y + M.top * M.scale * 0.35, M.pos.z);
    const dir = camera.position.clone().sub(controls.target);
    dir.y = Math.max(dir.y, dir.length() * 0.6);
    dir.normalize();
    startTween(t.clone().add(dir.multiplyScalar(1.1)), t, dur);
    return true;
  }
  // back on the map: pull out from a site and mark it
  function focus(s) {
    const M = marks[s.key];
    if (!M) return;
    state.openKey = s.key;
    mark(s);
    const v = siteView3(M, 1.6);
    startTween(v.pos, v.tgt, 1300);
  }
  function closeSite() {
    state.openKey = null;
    mark(null);
  }

  /* ------------------------------------------------------------ controls of this view */
  MODE_TXT.map = "Click a site to fly to it. Drag to move, right-drag to tilt and turn, scroll to zoom.";
  LEG.map = [
    "Map legend",
    [
      [css(ST_COL.ok), ST_TXT.ok],
      [css(ST_COL.warn), ST_TXT.warn],
      [css(ST_COL.bad), ST_TXT.bad],
      [css(ST_COL.none), ST_TXT.none],
    ],
  ];
  const seg = document.querySelector('#modes .seg[aria-label="View"]');
  seg.insertAdjacentHTML("afterbegin", `<button type="button" data-mode="map" aria-pressed="false">Map</button>`);
  seg.querySelector('[data-mode="map"]').addEventListener("click", () => setMode("map"));
  $(".dock .tg").insertAdjacentHTML(
    "beforeend",
    `<button class="chip mapOnly" id="tWan" type="button" aria-pressed="${state.wanOn}">WAN links</button><button class="chip mapOnly" id="tRange" type="button" aria-pressed="false">10 km rings</button><button class="chip mapOnly" id="tShips" type="button" aria-pressed="${state.shipsOn}" title="Drawn for scale. This is not live AIS traffic.">Sample ships</button>`,
  );
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div id="mapUi" class="mapOnly">
      <div id="mapStyle" class="seg" role="group" aria-label="Map style">
        <button type="button" data-style="sat" aria-pressed="false">Satellite</button>
        <button type="button" data-style="terrain" aria-pressed="false">Terrain</button>
        <button type="button" data-style="light" aria-pressed="false">Light</button>
        <button type="button" data-style="dark" aria-pressed="false">Dark</button>
      </div>
      <div id="mapNav">
        <button type="button" id="mNorth" aria-label="Turn the map north up" title="North up"><svg viewBox="0 0 32 32" aria-hidden="true"><path class="n" d="M16 4l5 12H11z"/><path class="s" d="M16 28l5-12H11z"/></svg></button>
        <button type="button" id="mIn" aria-label="Zoom in">+</button>
        <button type="button" id="mOut" aria-label="Zoom out">&minus;</button>
      </div>
      <div id="mapFoot"><span id="mPos"></span><span id="mScale"><i></i><b></b></span><span id="mCred"></span></div>
    </div>
    <div id="posBar" hidden><span id="posTxt"></span><button type="button" id="posSave" class="go">Save position</button><button type="button" id="posReset">Use default</button><button type="button" id="posCancel">Cancel</button></div>`,
  );
  $("#tRange").addEventListener("click", (ev) => {
    state.rangeOn = !state.rangeOn;
    rangeG.visible = state.rangeOn;
    ev.currentTarget.setAttribute("aria-pressed", state.rangeOn);
  });
  $("#tWan").addEventListener("click", (ev) => {
    state.wanOn = !state.wanOn;
    store.set("links", state.wanOn ? "1" : "0");
    ev.currentTarget.setAttribute("aria-pressed", state.wanOn);
  });
  $("#tShips").addEventListener("click", (ev) => {
    state.shipsOn = !state.shipsOn;
    store.set("ships", state.shipsOn ? "1" : "0");
    ev.currentTarget.setAttribute("aria-pressed", state.shipsOn);
  });
  const HAZE = { sat: 0xc9d6de, terrain: 0xc9d6de, light: 0xe9f4fb, dark: 0x0b1622 };
  function setStyle(name, keep) {
    const I = state.info;
    if (!ground || !I) return;
    if (name === "sat" && !I.sat.available) name = "terrain";
    state.style = name;
    if (keep) store.set("style", name);
    const layer = name === "terrain" ? "base" : I.sat.available ? "sat" : "base";
    if (ground.layer !== layer) ground.setLayer(layer);
    ground.uni.uDark.value = name === "dark" ? 1 : 0;
    ground.uni.uLight.value = name === "light" ? 1 : 0;
    ground.uni.uHaze.value.setHex(HAZE[name]);
    ms.background.setHex(HAZE[name]);
    document.body.dataset.map = name;
    document
      .querySelectorAll("#mapStyle [data-style]")
      .forEach((b) => b.setAttribute("aria-pressed", b.dataset.style === name));
    const credit = [layer === "sat" ? I.sat.attribution : I.base.attribution];
    if (RELIEF.ready) credit.push(`Heights ×${RELIEF.EXAG}: ${esc(I.dem.attribution)}`);
    $("#mCred").innerHTML = credit.filter(Boolean).join(" · ");
  }
  $("#mapStyle").addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-style]");
    if (!b) return;
    if (b.dataset.style === "sat" && !state.info.sat.available) {
      // maybe the server's internet came back since the page opened
      b.textContent = "Checking…";
      try {
        await fetchInfo();
      } catch (e) {
        /* reported just below */
      }
      b.textContent = "Satellite";
      if (!state.info.sat.available)
        return say("The server could not reach the satellite photos. The built-in map works without internet.");
    }
    setStyle(b.dataset.style, true);
  });
  const note = document.createElement("div");
  note.id = "mapNote";
  note.setAttribute("role", "status");
  document.body.appendChild(note);
  function say(t) {
    note.textContent = t;
    note.classList.add("on");
    clearTimeout(say.t);
    say.t = setTimeout(() => note.classList.remove("on"), 5200);
  }
  async function fetchInfo() {
    state.info = await api("/api/map/info");
    if (ground) ground.info = state.info;
    return state.info;
  }
  (async () => {
    try {
      await fetchInfo();
    } catch (e) {
      say("The map could not be loaded: " + e.message);
      return;
    }
    ground = new Ground(ms, state.info);
    applyPositions(state.info.sites);
    setStyle(store.get("style", "sat"));
    if (await RELIEF.load(state.info)) {
      ground.rebuild();
      applyPositions(state.info.sites);
      setStyle(state.style);
    }
  })();

  /* ------------------------------------------------------------ camera: moves like a map */
  const sph = new THREE.Spherical();
  const wheel = { k: 1, at: null };
  function zoomBy(f, ndc) {
    wheel.k = Math.max(0.05, Math.min(20, wheel.k * f));
    wheel.at = ndc || null;
  }
  cvs.addEventListener(
    "wheel",
    (ev) => {
      if (!state.active) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      tween = null;
      const r = cvs.getBoundingClientRect();
      const px = ev.deltaMode ? ev.deltaY * 30 : ev.deltaY;
      zoomBy(
        Math.exp(Math.max(-240, Math.min(240, px)) * 0.0017),
        new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1),
      );
    },
    { capture: true, passive: false },
  );
  $("#mIn").addEventListener("click", () => zoomBy(0.55));
  $("#mOut").addEventListener("click", () => zoomBy(1.8));
  $("#mNorth").addEventListener("click", () => {
    const d = camera.position.clone().sub(controls.target),
      flat = Math.hypot(d.x, d.z);
    startTween(controls.target.clone().add(new THREE.Vector3(0, d.y, Math.max(flat, d.length() * 0.12))), controls.target.clone(), 700);
  });
  function stepZoom(dt) {
    if (Math.abs(Math.log(wheel.k)) < 0.002) {
      wheel.k = 1;
      return;
    }
    const part = REDUCED ? 1 : 1 - Math.exp(-dt * 11);
    let f = Math.pow(wheel.k, part);
    wheel.k /= f;
    const d = camera.position.distanceTo(controls.target);
    f = Math.max(controls.minDistance / d, Math.min(controls.maxDistance / d, f));
    // hold the ground under the cursor still
    const anchor = wheel.at && ground ? ground.at(wheel.at, camera) : null;
    const a = anchor && anchor.distanceTo(camera.position) < d * 6 ? anchor : controls.target;
    const off = camera.position.clone().sub(controls.target);
    controls.target.lerp(new THREE.Vector3(a.x, 0, a.z), 1 - f);
    camera.position.copy(controls.target).add(off.multiplyScalar(f));
  }
  const saved = {};
  function mapControls(on) {
    if (on) {
      Object.assign(saved, {
        L: controls.mouseButtons.LEFT,
        R: controls.mouseButtons.RIGHT,
        t1: controls.touches.ONE,
        t2: controls.touches.TWO,
        sp: controls.screenSpacePanning,
        pol: controls.maxPolarAngle,
        min: controls.minDistance,
        max: controls.maxDistance,
        near: camera.near,
      });
      controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
      controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
      controls.touches.ONE = THREE.TOUCH.PAN;
      controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
      controls.screenSpacePanning = false;
      controls.maxPolarAngle = Math.PI * 0.42;
      controls.minDistance = 1.6;
      controls.maxDistance = 330;
      camera.near = 0.15;
    } else {
      controls.mouseButtons.LEFT = saved.L;
      controls.mouseButtons.RIGHT = saved.R;
      controls.touches.ONE = saved.t1;
      controls.touches.TWO = saved.t2;
      controls.screenSpacePanning = saved.sp;
      controls.maxPolarAngle = saved.pol;
      controls.minDistance = saved.min;
      controls.maxDistance = saved.max;
      camera.near = saved.near;
    }
    camera.updateProjectionMatrix();
  }

  function enter() {
    if (state.active) return;
    clearFail();
    stopFlow();
    closePanel();
    state.net = {
      pos: (tween ? tween.p1 : camera.position).clone(),
      tgt: (tween ? tween.t1 : controls.target).clone(),
      spin: controls.autoRotate,
    };
    state.active = true;
    mode = "map";
    document.body.classList.add("is-map");
    document
      .querySelectorAll("[data-mode]")
      .forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === "map"));
    controls.autoRotate = false;
    mapControls(true);
    $("#tSpin").setAttribute("aria-pressed", "false");
    $("#hint").innerHTML = MODE_TXT.map;
    $("#hint").style.opacity = 1;
    $("#legT").textContent = LEG.map[0];
    $("#leg").innerHTML =
      LEG.map[1].map(([c, t]) => `<li class="dot" style="--c:${c}"><i></i>${esc(t)}</li>`).join("") +
      `<li style="--c:${css(WCOL.mpls)}"><i></i>MPLS</li><li style="--c:${css(WCOL.p1)}"><i></i>Private1</li>`;
    $("#home").textContent = "Whole canal";
    const H = homeView();
    if (state.cam) {
      camera.position.copy(state.cam.pos);
      controls.target.copy(state.cam.tgt);
    } else {
      camera.position.copy(H.pos).multiplyScalar(1.45);
      controls.target.copy(H.tgt);
      startTween(H.pos, H.tgt, 1800);
    }
    refresh();
  }
  function leave() {
    if (!state.active) return;
    endEdit();
    state.cam = { pos: camera.position.clone(), tgt: controls.target.clone() };
    state.active = false;
    closeSite();
    tween = null;
    wheel.k = 1;
    mapControls(false);
    document.body.classList.remove("is-map");
    for (const L of mLabels) {
      L.el.style.display = "none";
      L.vis = false;
    }
    if (state.net) {
      camera.position.copy(state.net.pos);
      controls.target.copy(state.net.tgt);
      controls.autoRotate = state.net.spin;
      $("#tSpin").setAttribute("aria-pressed", state.net.spin);
    }
    panel.classList.remove("open");
    labelsDirty = true;
  }

  /* ------------------------------------------------------------ putting a site where it really is */
  function startEdit(key) {
    const M = marks[key];
    if (!M) return;
    state.edit = { M, lat: M.gs.lat, lon: M.gs.lon, from: { lat: M.gs.lat, lon: M.gs.lon }, moved: false };
    panel.classList.remove("open");
    document.body.classList.add("is-placing");
    $("#posBar").hidden = false;
    $("#posSave").disabled = true;
    editText();
    const v = siteView3(M, 0.8);
    v.pos.copy(v.tgt).add(new THREE.Vector3(0, 0.95, 0.3).normalize().multiplyScalar(6));
    startTween(v.pos, v.tgt, 900);
  }
  function editText() {
    const e = state.edit;
    $("#posTxt").innerHTML = e.moved
      ? `<b>${esc(e.M.s.title)}</b> ${e.lat.toFixed(5)}, ${e.lon.toFixed(5)}`
      : `Click the exact spot of <b>${esc(e.M.s.title)}</b> on the map`;
  }
  function endEdit(saved_) {
    const e = state.edit;
    if (!e) return;
    if (!saved_) place(e.M, e.from.lat, e.from.lon);
    state.edit = null;
    document.body.classList.remove("is-placing");
    $("#posBar").hidden = true;
    buildWan();
  }
  let press = null;
  cvs.addEventListener("pointerdown", (ev) => (press = [ev.clientX, ev.clientY, ev.button]));
  cvs.addEventListener("pointerup", (ev) => {
    const p = press;
    press = null;
    if (!state.active || !state.edit || !p || p[2] !== 0 || Math.hypot(ev.clientX - p[0], ev.clientY - p[1]) > 6) return;
    const r = cvs.getBoundingClientRect();
    const g = ground && ground.at(
      new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1),
      camera,
    );
    if (!g) return;
    const e = state.edit;
    e.lat = GEO.latAt(g.z);
    e.lon = GEO.lonAt(g.x);
    e.moved = true;
    place(e.M, e.lat, e.lon);
    $("#posSave").disabled = false;
    editText();
  });
  $("#posCancel").addEventListener("click", () => endEdit());
  async function savePos(del) {
    const e = state.edit;
    if (!e) return;
    try {
      const r = await api("/api/map/sites/" + encodeURIComponent(e.M.key), del ? { method: "DELETE" } : { method: "PUT", body: { lat: e.lat, lon: e.lon } });
      state.info.sites = r.sites;
      endEdit(true);
      applyPositions(r.sites);
      openSite(e.M.s, { stay: true });
      say(del ? "The default position is back." : "Position saved for everyone on this server.");
    } catch (err) {
      say("The position was not saved: " + err.message);
    }
  }
  $("#posSave").addEventListener("click", () => savePos(false));
  $("#posReset").addEventListener("click", () => savePos(true));

  /* ------------------------------------------------------------ read-outs */
  let curAt = 0;
  cvs.addEventListener("pointermove", (ev) => {
    if (!state.active || !ground || performance.now() - curAt < 60) return;
    curAt = performance.now();
    const r = cvs.getBoundingClientRect();
    const g = ground.at(
      new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1),
      camera,
    );
    const lat = g && GEO.latAt(g.z),
      lon = g && GEO.lonAt(g.x);
    $("#mPos").textContent =
      g && lat > 25 && lat < 35.5 && lon > 26.5 && lon < 38.5
        ? `${Math.abs(lat).toFixed(4)}° ${lat < 0 ? "S" : "N"}  ${lon.toFixed(4)}° E`
        : "";
  });
  function readouts() {
    // a round number of kilometres that fits in about 110 px at the middle of the view
    const d = camera.position.distanceTo(controls.target);
    const kmpp = (2 * d * Math.tan((camera.fov * Math.PI) / 360)) / innerHeight;
    let km = 0.05;
    for (const c of [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100]) if (c / kmpp <= 120) km = c;
    const el = $("#mScale");
    el.firstChild.style.width = Math.round(km / kmpp) + "px";
    el.lastChild.textContent = km < 1 ? km * 1000 + " m" : km + " km";
    const az = controls.getAzimuthalAngle();
    $("#mNorth svg").style.transform = `rotate(${az}rad)`;
  }

  /* ------------------------------------------------------------ frame */
  const pv = new THREE.Vector3();
  const PIN_AT = 24; // km from the camera: beyond this a site is a marker, closer it is a model
  let acc = 0,
    slow = 0;
  function tick(dt) {
    stepZoom(dt);
    // stay over the mapped area
    const T = controls.target,
      cx = Math.max(-330, Math.min(330, T.x)) - T.x,
      cz = Math.max(-330, Math.min(330, T.z)) - T.z;
    if (cx || cz) {
      T.x += cx;
      T.z += cz;
      camera.position.x += cx;
      camera.position.z += cz;
    }
    // and above the hills
    const floor = RELIEF.heightAt(camera.position.x, camera.position.z) + 0.35;
    if (camera.position.y < floor) camera.position.y = floor;
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();

    const far = camera.position.distanceTo(controls.target);
    Ribbon.time.value += dt;
    renderer.getSize(Ribbon.res.value);
    if (ground) {
      ground.uni.uDetail.value = Math.max(0, Math.min(1, (13 - far) / 9));
      ground.update(camera, dt);
    }
    const fade = (a, b) => Math.max(0, Math.min(1, (far - a) / (b - a)));

    canalLine.opacity = 0.85 * fade(38, 95);
    newLine.opacity = 0.6 * fade(38, 95);
    shipG.visible = state.shipsOn && far < 62;
    if (shipG.visible) {
      const k = Math.max(1, Math.min(2.6, far / 15));
      for (const m of mships) {
        const d = m.userData;
        if (!REDUCED) d.u = (d.u + d.dir * d.v * dt * 1.4 + 1) % 1;
        const p = canalCurve.getPointAt(d.u),
          t = canalCurve.getTangentAt(d.u);
        m.position.set(p.x, Y.flat, p.z);
        m.lookAt(p.x + t.x * d.dir, Y.flat, p.z + t.z * d.dir);
        m.scale.setScalar(k);
      }
    }

    // models keep a readable size; the shadow box follows the view
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 240);
    const sweepA = (1 - fade(48, 90)) * (0.35 + 0.65 * fade(6, 18));
    for (const k in marks) {
      const M = marks[k];
      const d = camera.position.distanceTo(M.pos);
      M.pinned = d > PIN_AT;
      const s = Math.min(0.62, Math.max(0.045, d / 74));
      M.scale = s;
      M.grp.visible = !M.pinned;
      M.grp.scale.setScalar(s);
      M.label.pos.y = M.pos.y;
      if (M.beacon) M.beacon.visible = M.status !== "bad" || pulse > 0.3;
      M.ring.opacity = M.pinned ? 0 : M.status === "bad" ? 0.35 + 0.65 * pulse : 0.9;
      if (M.sweep) {
        if (!REDUCED && !CALM) M.head.rotation.y += dt * 2.1;
        M.sweep.rotation.y = M.head.rotation.y;
        M.sweep.visible = sweepA > 0.01;
        M.disc.material.opacity = sweepA * (state.style === "dark" ? 0.85 : 0.7);
      }
    }
    const O = state.openKey && marks[state.openKey];
    if (O) {
      sel.mesh.position.set(O.pos.x, O.pos.y + Y.flat, O.pos.z);
      sel.mesh.scale.setScalar(O.pinned ? far * 0.02 : (O.foot + 1.1) * O.scale);
      sel.opacity = O.pinned ? 0 : 0.95;
    } else sel.opacity = 0;
    if (state.edit) sel.opacity = 0;
    const hb = Math.min(60, Math.max(1.2, far * 0.62));
    const sc = sunM.shadow.camera;
    sunM.castShadow = far < PIN_AT;
    if (Math.abs(sc.right - hb) > hb * 0.04) {
      sc.left = sc.bottom = -hb;
      sc.right = sc.top = hb;
      sc.near = 1;
      sc.far = 260;
      sc.updateProjectionMatrix();
    }
    sunM.target.position.copy(controls.target);
    sunM.position.copy(controls.target).add(SUN_DIR);

    // links: an overview layer. A site under the pointer or open in the panel keeps its own
    const pickK = state.hoverKey || state.openKey;
    const base = state.wanOn ? 0.9 * fade(30, 70) : 0;
    for (const w of wanLines) {
      const mine = pickK && (w.a === pickK || w.b === pickK);
      const want = state.edit ? 0 : mine ? Math.max(0.95 * fade(9, 26), base) : pickK ? base * 0.16 : w.down ? Math.max(base, 0.9 * fade(16, 40)) : base;
      w.now += (want - w.now) * Math.min(1, dt * 9);
      w.rib.opacity = w.now;
      w.rib.width = mine ? 2.2 : w.down ? 1.9 : 1.4;
    }

    acc += dt;
    slow += dt;
    if (acc > 2) {
      acc = 0;
      refresh();
    }
    if (slow > 0.12) {
      slow = 0;
      readouts();
    }
    layoutLabels(far);
  }

  /* Labels: keep each pill clear of the marker it names, of the other markers, of the fixed chrome
     and of the viewport edge, then of the labels already placed. */
  function layoutLabels(far) {
    const w = innerWidth,
      h = innerHeight,
      hud = hudBoxes(),
      boxes = [];
    // sites that would sit on top of each other share one marker
    const seen = [];
    for (const k in marks) {
      const M = marks[k];
      pv.copy(M.pos).project(camera);
      M.sx = ((pv.x + 1) / 2) * w;
      M.sy = ((1 - pv.y) / 2) * h;
      M.on = pv.z < 1 && M.sx > -30 && M.sx < w + 30 && M.sy > -30 && M.sy < h + 60;
      M.group = null;
      if (M.on && M.pinned && !(state.edit && state.edit.M === M)) seen.push(M);
      else M.pin.style.display = "none";
    }
    seen.sort((a, b) => b.label.prio - a.label.prio || a.label.seq - b.label.seq);
    const heads = [];
    for (const M of seen) {
      const H = heads.find((q) => Math.hypot(q.sx - M.sx, q.sy - M.sy) < (q.kind === "dc" ? 25 : 21));
      if (H) {
        H.group.push(M);
        M.pin.style.display = "none";
        M.group = null;
        M.hidden = true;
      } else {
        M.group = [M];
        M.hidden = false;
        heads.push(M);
      }
    }
    for (const H of heads) {
      const n = H.group.length;
      const st = H.group.reduce((a, q) => (ST_RANK[q.status] > ST_RANK[a] ? q.status : a), "none");
      const big = H.kind === "dc" ? 15 : H.kind === "radar" ? 11 : 12;
      if (H.pin.style.display) H.pin.style.display = "";
      H.pin.style.transform = `translate(${H.sx.toFixed(1)}px,${H.sy.toFixed(1)}px) translate(-50%,-50%)`;
      if (H.pin.dataset.st !== st) H.pin.dataset.st = st;
      const risk = H.group.reduce((a, q) => a + (q.risk || 0), 0); // of every site under this marker
      if (H.shownRisk !== risk) {
        H.shownRisk = risk;
        flag(H.pin, risk);
        flag(H.label.el, risk);
        H.label.w = 0;
      }
      if (risk && H.label.el.dataset.st !== st) H.label.el.dataset.st = st;
      if (H.pin.dataset.n !== String(n)) {
        H.pin.dataset.n = n;
        H.more.hidden = n < 2;
        H.more.textContent = n < 2 ? "" : "+" + (n - 1);
        H.label.el.title = n < 2 ? H.s.title : H.group.map((q) => q.s.title).join(", ");
        H.label.w = 0;
      }
      boxes.push({ m: H, cx: H.sx, x0: H.sx - big, x1: H.sx + big, y0: H.sy - big, y1: H.sy + big });
    }
    for (const k in marks) {
      const M = marks[k];
      if (!M.on || M.pinned) {
        if (!M.pinned) M.hidden = false;
        continue;
      }
      M.hidden = false;
      if (M.pin.dataset.n !== "1") {
        M.pin.dataset.n = "1";
        M.more.hidden = true;
        M.label.w = 0;
      }
      const b = screenBox(M);
      if (b) boxes.push(b);
    }
    const placed = [];
    const order = mLabels.slice().sort((a, b) => b.prio - a.prio || a.seq - b.seq);
    const kmStep = far > 170 ? 40 : far > 95 ? 20 : 10;
    for (const L of order) {
      if (L.mark && (L.mark.hidden || !L.mark.on || state.edit)) {
        hideLabel(L);
        continue;
      }
      if (L.kind === "km" && (L.km % kmStep || far < 9)) {
        hideLabel(L);
        continue;
      }
      if (L.kind === "place" && (far < 7 || (L.small && far > 260) || (!L.small && far < 22))) {
        hideLabel(L);
        continue;
      }
      pv.copy(L.pos).project(camera);
      const x = ((pv.x + 1) / 2) * w,
        y = ((1 - pv.y) / 2) * h;
      if (!L.mark && (pv.z >= 1 || x < -40 || x > w + 40 || y < 0 || y > h)) {
        hideLabel(L);
        continue;
      }
      if (!L.w) {
        L.el.style.display = "";
        L.w = L.el.offsetWidth || 80;
        L.h = L.el.offsetHeight || 18;
      }
      const b = L.mark ? boxes.find((q) => q.m === L.mark) : null;
      const cands = b ? siteCands(L, b) : L.kind === "km" ? [[x - 3, y - L.h / 2, x - 3 + L.w, y + L.h / 2]] : placeCands(L, x, y);
      let rect = null;
      for (const c of cands) {
        const r = L.mark ? clampRect(c, L, w, h) : c;
        if (!r) continue;
        if (hitsAny(r, placed, 3) || hitsBoxes(r, boxes, L.mark) || hitsAny(r, hud, 2)) continue;
        rect = r;
        break;
      }
      if (!rect) {
        hideLabel(L);
        continue;
      }
      placed.push(rect);
      L.el.style.transform = `translate(${rect[0].toFixed(1)}px,${rect[1].toFixed(1)}px)`;
      if (!L.vis) {
        L.el.style.display = "";
        L.vis = true;
      }
      if (L.line) drawLeader(L, rect, b);
    }
  }

  /* ------------------------------------------------------------ label geometry */
  const _bp = new THREE.Vector3();
  // the model's silhouette on screen: base centre, width and height in pixels
  function screenBox(M) {
    const d = camera.position.distanceTo(M.pos);
    if (!M.label || d < 0.5) return null;
    _bp.copy(M.pos).project(camera);
    if (_bp.z >= 1) return null;
    const cx = ((_bp.x + 1) / 2) * innerWidth,
      cy = ((1 - _bp.y) / 2) * innerHeight;
    const ppu = innerHeight / 2 / (Math.tan((camera.fov * Math.PI) / 360) * d);
    // a little wider than the footprint: antennae and roof plant stick out past it
    const hw = Math.max(3, M.foot * M.scale * ppu * 1.12 + 2),
      hh = Math.max(4, M.top * M.scale * ppu * 1.04);
    return { m: M, cx, x0: cx - hw, x1: cx + hw, y0: cy - hh, y1: cy };
  }
  function siteCands(L, b) {
    const g = 7,
      mid = (b.y0 + b.y1) / 2 - L.h / 2;
    const right = [b.x1 + g, mid, b.x1 + g + L.w, mid + L.h];
    const left = [b.x0 - g - L.w, mid, b.x0 - g, mid + L.h];
    const above = [b.cx - L.w / 2, b.y0 - g - L.h, b.cx + L.w / 2, b.y0 - g];
    const lowR = [b.x1 + g, b.y0 - L.h / 2, b.x1 + g + L.w, b.y0 + L.h / 2];
    const lowL = [b.x0 - g - L.w, b.y0 - L.h / 2, b.x0 - g, b.y0 + L.h / 2];
    const below = [b.cx - L.w / 2, b.y1 + g, b.cx + L.w / 2, b.y1 + g + L.h];
    return L.side > 0
      ? [right, above, left, lowR, lowL, below]
      : [left, above, right, lowL, lowR, below];
  }
  function placeCands(L, x, y) {
    const g = 7;
    return [
      [x - L.w / 2, y - L.h / 2, x + L.w / 2, y + L.h / 2],
      [x + g, y - L.h / 2, x + g + L.w, y + L.h / 2],
      [x - g - L.w, y - L.h / 2, x - g, y + L.h / 2],
      [x - L.w / 2, y - g - L.h, x + L.w / 2, y - g],
    ];
  }
  // keep the whole pill on screen: slide it in from the edge instead of clipping it
  function clampRect(c, L, w, h) {
    if (L.w > w - 12 || L.h > h - 12) return null;
    const x0 = Math.min(Math.max(c[0], 6), w - 6 - L.w);
    const y0 = Math.min(Math.max(c[1], 6), h - 6 - L.h);
    return [x0, y0, x0 + L.w, y0 + L.h];
  }
  function hitsAny(r, list, pad) {
    for (const q of list)
      if (r[0] < q[2] + pad && r[2] > q[0] - pad && r[1] < q[3] + pad && r[3] > q[1] - pad)
        return true;
    return false;
  }
  function hitsBoxes(r, boxes, own) {
    for (const q of boxes) {
      if (q.m === own) continue;
      if (r[0] < q.x1 + 2 && r[2] > q.x0 - 2 && r[1] < q.y1 + 2 && r[3] > q.y0 - 2) return true;
    }
    return false;
  }
  function hideLabel(L) {
    if (L.el.style.display !== "none") {
      L.el.style.display = "none";
      L.vis = false;
    }
    if (L.line) {
      L.line.setAttribute("x1", 0);
      L.line.setAttribute("x2", 0);
    }
  }
  // hairline from the pill to the model edge it belongs to
  function drawLeader(L, r, b) {
    if (!b) return;
    const ax = r[0] >= b.x1 ? b.x1 : r[2] <= b.x0 ? b.x0 : b.cx;
    const ay = Math.min(b.y1, Math.max(b.y0, (r[1] + r[3]) / 2));
    const lx = r[0] >= b.x1 ? r[0] : r[2] <= b.x0 ? r[2] : (r[0] + r[2]) / 2;
    const ly = Math.min(r[3] - 4, Math.max(r[1] + 4, ay));
    const dx = lx - ax,
      dy = ly - ay;
    const show = Math.abs(dx) + Math.abs(dy) > 3;
    L.line.setAttribute("x1", ax.toFixed(1));
    L.line.setAttribute("y1", ay.toFixed(1));
    L.line.setAttribute("x2", show ? lx.toFixed(1) : ax.toFixed(1));
    L.line.setAttribute("y2", show ? ly.toFixed(1) : ay.toFixed(1));
    L.line.style.display = show ? "" : "none";
  }
  // the fixed chrome: labels never sit under a panel, the rail or the legend
  const HUD_SEL = ["#shell", "#search", "#modes", "#rail", ".dock", "#live", "#home", "#hint", "#panel", "#isoBar", "#incbar", "#mapStyle", "#mapNav", "#mapFoot", "#zxPop"];
  let hudCache = [],
    hudAt = -1e9;
  function hudBoxes() {
    const t = performance.now();
    if (t - hudAt < 500) return hudCache;
    hudAt = t;
    hudCache = [];
    for (const sel of HUD_SEL) {
      const el = document.querySelector(sel);
      if (!el) continue;
      if (el.id === "isoBar" && el.hidden) continue;
      if (el.id === "panel" && !el.classList.contains("open")) continue;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || +st.opacity < 0.05) continue;
      const q = el.getBoundingClientRect();
      if (q.width < 1 || q.height < 1) continue;
      hudCache.push([q.left, q.top, q.right, q.bottom]);
    }
    return hudCache;
  }

  function hitTest() {
    if (state.edit) return null;
    // towers in front can cover the base of the next site: take the site whose base is nearest the ray
    const hs = ray.intersectObjects(pickM, false);
    let best = null,
      bd = 1e9;
    for (const hh of hs) {
      const M = hh.object.userData.obj,
        d = ray.ray.distanceSqToPoint(M.pos);
      if (!M.pinned && d < bd) {
        bd = d;
        best = M;
      }
    }
    hover(best);
    return best;
  }
  function home() {
    if (panel.classList.contains("open")) panel.classList.remove("open");
    closeSite();
    const H = homeView();
    startTween(H.pos, H.tgt, 1500);
  }

  panel.addEventListener("click", (ev) => {
    const t = ev.target.closest("button");
    if (!t) return;
    if (t.dataset.min) return enterFromMap(sites[t.dataset.min]);
    if (t.dataset.mrisk) {
      const p = ZBX.now.problems.find((x) => x.id === t.dataset.mrisk);
      return p && ZBX.go(p);
    }
    if (t.dataset.mpos) return startEdit(t.dataset.mpos);
    if (t.dataset.mep) {
      const s = sites[state.openKey],
        e = s && s.epMap[t.dataset.mep];
      if (!e) return;
      return select(e);
    }
    if (t.id === "px" && state.active) closeSite();
  });
  document.addEventListener("keydown", (ev) => {
    if (!state.active || ev.key !== "Escape") return;
    if (state.edit) return endEdit();
    closeSite();
  });

  // status follows the live feed, not the next tick
  const _applyLive = applyState;
  applyState = function (s) {
    _applyLive(s);
    refresh();
  };

  return {
    scene: ms,
    marks,
    get active() {
      return state.active;
    },
    get ground() {
      return ground;
    },
    get settled() {
      return !!ground && ground.settled;
    },
    set onEnterSite(f) {
      enterFromMap = f;
    },
    pick,
    state,
    setStyle,
    enter,
    leave,
    tick,
    hitTest,
    openSite,
    dive,
    focus,
    home,
    refresh,
    proj,
    hudBoxes,
  };
})();

if (MAP) {
  /* ---------------------------------------------------------- site zoom
     Clicking a site on the map flies into it, then hands over to the
     physical topology with every other site hidden, so it reads as the
     inside of that site. "Back to map" reverses it. */
  const _setModeMap = setMode;
  const _selectMap = select;
  const ISO = { s: null, saved: [], busy: false };
  const shade = document.createElement("div");
  shade.id = "zoomFade";
  document.body.insertBefore(shade, $("#tip"));
  const bar = document.createElement("div");
  bar.id = "isoBar";
  bar.hidden = true;
  bar.innerHTML = `<button type="button" id="isoBack">Back to map</button><span id="isoTxt"></span>`;
  document.body.insertBefore(bar, $("#tip"));
  const wait = (ms) => new Promise((r) => setTimeout(r, REDUCED ? 0 : ms));
  const fade = (on) => shade.classList.toggle("on", on);

  function isolate(s) {
    /* the map's site-state ring is scaled for the whole canal: inside a site it
       lands as a stray disc behind the devices, so it stays out of this view */
    const keep = new Set([s.group, grid, hl, packet, TRACE.group, LV.plan, RISK.group]);
    for (const L of links)
      if (L.obj && L.a.site === s && L.b.site === s) keep.add(L.obj);
    ISO.saved = [];
    for (const o of scene.children) {
      if (o.isLight || keep.has(o) || !o.visible) continue;
      o.visible = false;
      ISO.saved.push(o);
    }
    // the bar above already says "Inside <site>": the floating site label would only
    // collide with it, so the isolated view keeps the device labels alone
    const mine = new Set(s.devices.map((d) => d.label));
    for (const L of labelList) L.isoHide = !mine.has(L);
    ISO.s = s;
    RISK.place();
    document.body.classList.add("is-site");
    $("#isoTxt").innerHTML =
      `Inside <b>${esc(s.title)}</b> · point at a cable or a port to follow it`;
    bar.hidden = false;
    $("#home").textContent = "Back to the map";
    labelsDirty = true;
  }
  function unisolate() {
    if (!ISO.s) return;
    for (const o of ISO.saved) o.visible = true;
    ISO.saved = [];
    for (const L of labelList) L.isoHide = false;
    ISO.s = null;
    RISK.place();
    document.body.classList.remove("is-site");
    bar.hidden = true;
    $("#home").textContent = "Whole canal";
    labelsDirty = true;
  }
  // the view that frames a whole site from above and in front
  function siteView(s) {
    const c = s.center.clone(),
      d = Math.max(16.5, s.size * 1.12, s.top * 1.95) * Math.min(2, Math.max(1, 0.8 / camera.aspect));
    return {
      pos: c
        .clone()
        .add(new THREE.Vector3(0.13, 0.4, 0.9).normalize().multiplyScalar(d)),
      tgt: c,
    };
  }

  async function enterSite(s, then) {
    if (ISO.busy || !s || !s.group) return;
    ISO.busy = true;
    try {
      if (MAP.active && MAP.dive(s, 950)) {
        await wait(620);
        fade(true);
        await wait(330);
      } else if (ISO.s) {
        fade(true);
        await wait(250);
      }
      unisolate();
      if (mode !== "physical") _setModeIso("physical");
      isolate(s);
      _selectMap(s, { stay: true });
      // arrive from above the site and settle into a framed view
      const v = siteView(s);
      tween = null;
      controls.target.copy(v.tgt);
      camera.position
        .copy(v.tgt)
        .add(
          new THREE.Vector3(0.1, 1, 0.25)
            .normalize()
            .multiplyScalar(v.pos.distanceTo(v.tgt) * 0.45),
        );
      controls.autoRotate = false;
      $("#tSpin").setAttribute("aria-pressed", "false");
      startTween(v.pos, v.tgt, 1400);
      fade(false);
      if (then) {
        await wait(900);
        _selectMap(then);
      }
    } finally {
      ISO.busy = false;
    }
  }
  async function exitSite(toMap) {
    if (ISO.busy) return;
    const s = ISO.s;
    ISO.busy = true;
    try {
      if (toMap) {
        fade(true);
        await wait(280);
      }
      unisolate();
      if (toMap) {
        closePanel();
        MAP.enter();
        if (s) MAP.focus(s);
        fade(false);
      }
    } finally {
      ISO.busy = false;
    }
  }
  function _setModeIso(m) {
    if (MAP.active) MAP.leave();
    return _setModeMap(m);
  }

  setMode = function (m) {
    if (ISO.s && !ISO.busy) {
      if (m === "map") return exitSite(true);
      unisolate();
    }
    if (m === "map") return MAP.enter();
    return _setModeIso(m);
  };
  const siteOf = (o) =>
    o.devices ? o : o.site && o.site.devices ? o.site : null;
  select = function (o, opts) {
    if (!o) return;
    if (MAP.active) {
      if (o.mapSite) return MAP.pick(o);
      if (o.devices) return MAP.marks[o.key] ? MAP.openSite(o) : enterSite(o);
      const s = siteOf(o);
      if (s && s.group && !o.isLink) return enterSite(s, o);
      _setModeIso("physical");
    } else if (ISO.s && !ISO.busy) {
      const s = siteOf(o);
      if (o.isLink) {
        if (!(o.a.site === ISO.s && o.b.site === ISO.s)) unisolate();
      } else if (s && s !== ISO.s && s.group)
        return enterSite(s, o.devices ? null : o);
      else if (!s) unisolate();
    }
    return _selectMap(o, opts);
  };
  $("#isoBack").addEventListener("click", () => exitSite(true));
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !ISO.s || document.activeElement === $("#q"))
      return;
    if (panel.classList.contains("open")) return; // the first Escape closes the panel
    exitSite(true);
  });
  $("#home").addEventListener(
    "click",
    (ev) => {
      if (ISO.s) {
        ev.stopImmediatePropagation();
        return exitSite(true).then(() => MAP.home());
      }
      if (!MAP.active) return;
      ev.stopImmediatePropagation();
      MAP.home();
    },
    true,
  );
  // open on the map unless the address asks for the network view
  const want = new URLSearchParams(location.search).get("view");
  if (want !== "network" && want !== "physical") {
    setMode("map");
    const at = new URLSearchParams(location.search).get("site");
    if (at && MAP.marks[at]) setTimeout(() => MAP.openSite(sites[at]), 700);
  }
  // ?dev=NAME and ?host=NAME|IP open that object inside its site; the Zabbix popups link here
  const one = new URLSearchParams(location.search);
  const target = one.get("dev") || one.get("host");
  if (target)
    setTimeout(() => {
      RISK.show({ key: target });
      history.replaceState(null, "", "/3d/");
    }, 900);
  $("#b2d").addEventListener("click", () => (location.href = "/#/map"));
  MAP.onEnterSite = (s) => enterSite(s);
  const show = (m, view) => () => {
    if (PKT.isOpen()) PKT.close();
    if (mode !== m || ISO.s) setMode(m);
    history.replaceState(null, "", "/3d/" + (view ? "?view=" + view : ""));
  };
  SHELL.wire({
    take: { map: show("map", ""), topology: show("physical", "network"), simulator: () => PKT.open() },
    password: () => (location.href = "/#/password"),
    signout: async () => {
      try {
        await api("/api/logout", { method: "POST" });
      } catch (e) {
        /* the login page is where this ends either way */
      }
      location.href = "/";
    },
  });
  const sync = () => SHELL.active(PKT.isOpen() ? "simulator" : MAP.active ? "map" : "topology");
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  sync();
  window.__map = MAP;
  window.__site = {
    enter: enterSite,
    exit: exitSite,
    get current() {
      return ISO.s;
    },
  };
}
