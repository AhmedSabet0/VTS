/* Map view: the network on a 3D map of the canal zone, radar towers at the radar sites */
"use strict";

const MAP = (() => {
  const G = window.VTS_GEO,
    GS = window.VTS_GEO_SITES || {},
    PLACES = window.VTS_GEO_PLACES || [];
  if (!G) return null;

  const O = G.origin;
  const proj = (lat, lon, y) =>
    new THREE.Vector3((lon - O.lon) * O.kx, y || 0, -(lat - O.lat) * O.kz);
  const ST_COL = {
    ok: 0x1e9e57,
    warn: 0xe08a00,
    bad: 0xd93025,
    none: 0x8a96a3,
  };
  const ST_TXT = {
    ok: "All devices up",
    warn: "A host is down",
    bad: "A device is down",
    none: "No live data",
  };
  // cartographic palette: quiet land, clear water, roads only as context
  const COL = {
    paper: 0xe9edf1,
    sea: 0xa6cde2,
    coast: 0x7fb0cd,
    land: 0xf2f0ea,
    landSide: 0xd8d2c2,
    urban: 0xe3ded3,
    river: 0x9cc8e0,
    major: 0xe2b56a,
    road: 0xd3cbbb,
    rail: 0x9aa0a6,
    canal: 0x8fc2df,
    canalEdge: 0x5d9cc2,
  };
  const Y = {
    sea: 0,
    land: 0.12,
    urban: 0.125,
    lake: 0.13,
    line: 0.14,
    canal: 0.15,
  };

  const ms = new THREE.Scene();
  ms.fog = new THREE.Fog(COL.paper, 320, 760);
  ms.add(new THREE.HemisphereLight(0xffffff, 0xd9d4c8, 0.47));
  const sunM = new THREE.DirectionalLight(0xffffff, 0.56);
  sunM.position.set(40, 90, 30);
  sunM.castShadow = true;
  sunM.shadow.mapSize.set(2048, 2048);
  sunM.shadow.bias = -0.0005;
  ms.add(sunM, sunM.target);
  const fill = new THREE.DirectionalLight(0xffffff, 0.07);
  fill.position.set(-80, 50, -60);
  ms.add(fill);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  /* ------------------------------------------------------------ base map */
  const [[x0, z0], [x1, z1]] = G.bbox;
  const paper = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 4000),
    new THREE.MeshBasicMaterial({ color: COL.paper }),
  );
  paper.rotation.x = -Math.PI / 2;
  paper.position.y = -0.4;
  ms.add(paper);
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(x1 - x0, z1 - z0),
    new THREE.MeshLambertMaterial({ color: COL.sea }),
  );
  sea.rotation.x = -Math.PI / 2;
  sea.position.set((x0 + x1) / 2, Y.sea, (z0 + z1) / 2);
  sea.receiveShadow = true;
  ms.add(sea);

  function shapeOf(p) {
    const sh = new THREE.Shape(
      p.outer.map(([x, z]) => new THREE.Vector2(x, -z)),
    );
    for (const h of p.holes || [])
      sh.holes.push(
        new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, -z))),
      );
    return sh;
  }
  function flat(shapes, color, y) {
    const m = new THREE.Mesh(
      new THREE.ShapeGeometry(shapes),
      new THREE.MeshLambertMaterial({ color }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.y = y;
    m.receiveShadow = true;
    ms.add(m);
    return m;
  }
  function polyline(list, color, y, opts) {
    const pos = [];
    for (const l of list)
      for (let i = 1; i < l.length; i++)
        pos.push(l[i - 1][0], y, l[i - 1][1], l[i][0], y, l[i][1]);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    const mat =
      opts && opts.dash
        ? new THREE.LineDashedMaterial({
            color,
            dashSize: 0.8,
            gapSize: 0.6,
            transparent: true,
            opacity: 0.8,
          })
        : new THREE.LineBasicMaterial({
            color,
            transparent: true,
            opacity: (opts && opts.opacity) || 1,
          });
    const L = new THREE.LineSegments(g, mat);
    if (opts && opts.dash) L.computeLineDistances();
    ms.add(L);
    return L;
  }
  const land = new THREE.Mesh(
    new THREE.ExtrudeGeometry(G.land.map(shapeOf), {
      depth: Y.land,
      bevelEnabled: false,
    }),
    [
      new THREE.MeshLambertMaterial({ color: COL.land }),
      new THREE.MeshLambertMaterial({ color: COL.landSide }),
    ],
  );
  land.rotation.x = -Math.PI / 2;
  land.receiveShadow = true;
  ms.add(land);
  polyline(
    G.land.flatMap((p) => [p.outer, ...(p.holes || [])]),
    COL.coast,
    Y.land + 0.005,
  );
  flat(G.urban.map(shapeOf), COL.urban, Y.urban);
  for (const L of G.lakes) {
    flat(shapeOf(L), COL.sea, Y.lake);
    polyline([L.outer], COL.coast, Y.lake + 0.004);
  }
  polyline(G.rivers, COL.river, Y.line);
  polyline(G.roads.road, COL.road, Y.line);
  polyline(G.roads.major, COL.major, Y.line + 0.002);
  polyline(G.rail, COL.rail, Y.line + 0.003, { dash: true });

  // the canal: a water ribbon with darker banks and a dashed shipping lane
  const canalPts = G.canal.map(([x, z]) => new THREE.Vector3(x, Y.canal, z));
  const canalCurve = new THREE.CatmullRomCurve3(canalPts, false, "centripetal");
  (function ribbon() {
    const n = 500,
      half = 0.42,
      pos = [],
      idx = [],
      bankL = [],
      bankR = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n,
        p = canalCurve.getPointAt(u),
        t = canalCurve.getTangentAt(u);
      const l = Math.hypot(t.x, t.z) || 1,
        nx = -t.z / l,
        nz = t.x / l;
      pos.push(
        p.x + nx * half,
        p.y,
        p.z + nz * half,
        p.x - nx * half,
        p.y,
        p.z - nz * half,
      );
      bankL.push([p.x + nx * half, p.z + nz * half]);
      bankR.push([p.x - nx * half, p.z - nz * half]);
      if (i) {
        const a = 2 * i - 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    ms.add(
      new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({
          color: COL.canal,
          side: THREE.DoubleSide,
        }),
      ),
    );
    polyline([bankL, bankR], COL.canalEdge, Y.canal + 0.004);
  })();
  // ships moving along the canal
  const mships = [];
  const hullGeo = new THREE.BoxGeometry(0.2, 0.12, 0.85);
  const deckGeo = new THREE.BoxGeometry(0.16, 0.12, 0.22);
  for (let i = 0; i < (CALM || REDUCED ? 0 : 12); i++) {
    const m = new THREE.Group();
    const hull = new THREE.Mesh(
      hullGeo,
      new THREE.MeshLambertMaterial({
        color: [0x34495e, 0x7a2e2e, 0x2e4a7a][i % 3],
      }),
    );
    const deck = new THREE.Mesh(
      deckGeo,
      new THREE.MeshLambertMaterial({ color: 0xffffff }),
    );
    deck.position.set(0, 0.12, -0.28);
    m.add(hull, deck);
    m.userData = {
      u: i / 12,
      dir: i % 2 ? 1 : -1,
      v: 0.0012 + (i % 3) * 0.00025,
    };
    ms.add(m);
    mships.push(m);
  }

  /* ------------------------------------------------------------ labels */
  const mlab = document.createElement("div");
  mlab.id = "mlabels";
  document.body.insertBefore(mlab, $("#tip"));
  // leader lines: the label sits clear of the model and a hairline ties it back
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
      dot: null,
    };
    if (L.kind === "site") {
      L.line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      L.dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      L.dot.setAttribute("r", "1.8");
      lead.appendChild(L.line);
      lead.appendChild(L.dot);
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
      proj(p.lat, p.lon, 0.5),
      p.water ? 1 : p.region ? 1 : p.minor ? 2 : 3,
      null,
      0,
      "place",
    );
  const ICON = {
    radar: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 15V7M5 15l3-8 3 8M2.5 5.2 13.5 3.8" /><circle cx="8" cy="4.5" r="1.1" /></svg>`,
    dc: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="2" width="10" height="12" rx="1" /><path d="M5.5 5h5M5.5 8h5M5.5 11h5" /></svg>`,
    office: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 14V6l5.5-3.5L13.5 6v8M6.5 14v-4h3v4" /></svg>`,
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
  function fence(g, w, d) {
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
    g.add(new THREE.LineSegments(geo, MT.fence));
  }
  // a VTS radar site: lattice tower, platform with railing, turning unit,
  // slotted-waveguide antenna, equipment shelter and a fenced pad
  function radarModel(M) {
    const g = new THREE.Group(),
      H = 5.2,
      b0 = 0.72,
      b1 = 0.3,
      seg = 5;
    box(g, 4.6, 0.1, 4.0, MT.concrete, 0.3, 0.05, 0);
    fence(g, 4.6, 4.0);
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
    cv.width = cv.height = 256;
    const c = cv.getContext("2d");
    const gr = c.createConicGradient(Math.PI / 2, 128, 128);
    gr.addColorStop(0, "rgba(15,124,138,0.42)");
    gr.addColorStop(0.01, "rgba(15,124,138,0.2)");
    gr.addColorStop(0.16, "rgba(15,124,138,0)");
    gr.addColorStop(1, "rgba(15,124,138,0)");
    c.fillStyle = gr;
    c.beginPath();
    c.arc(128, 128, 127, 0, Math.PI * 2);
    c.fill();
    return new THREE.CanvasTexture(cv);
  })();
  const sweepGeo = new THREE.CircleGeometry(10, 64);
  const ringGeo = new THREE.RingGeometry(0.93, 1, 64);
  const rangeGeo = new THREE.RingGeometry(9.94, 10, 128);
  const rangeG = new THREE.Group();
  rangeG.visible = false;
  ms.add(rangeG);

  const marks = {};
  const pickM = [];
  const isRadar = (k) => !!(GS[k] && GS[k].radar);
  for (const k in GS) {
    const s = sites[k];
    if (!s) continue;
    const gs = GS[k];
    const at = proj(gs.lat, gs.lon, Y.land);
    const M = {
      key: k,
      s,
      gs,
      pos: at,
      mapSite: true,
      status: "none",
      scale: 1,
    };
    const grp = new THREE.Group();
    grp.position.copy(at);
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
    // status ring on the ground
    const ring = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: ST_COL.none,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.12;
    ring.scale.setScalar(M.foot + 0.35);
    grp.add(ring);
    const hitM = new THREE.Mesh(
      new THREE.CylinderGeometry(M.foot, M.foot, M.top, 10),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitM.position.y = M.top / 2;
    hitM.userData.obj = M;
    grp.add(hitM);
    pickM.push(hitM);
    ms.add(grp);
    Object.assign(M, { grp, ring, r: M.foot });
    if (isRadar(k) && !s.ghost) {
      const sw = new THREE.Group();
      sw.position.set(at.x, Y.canal + 0.02, at.z);
      const disc = new THREE.Mesh(
        sweepGeo,
        new THREE.MeshBasicMaterial({
          map: sweepTex,
          transparent: true,
          depthWrite: false,
        }),
      );
      disc.rotation.x = -Math.PI / 2;
      sw.add(disc);
      ms.add(sw);
      M.sweep = sw;
      const line = new THREE.Mesh(
        rangeGeo,
        new THREE.MeshBasicMaterial({
          color: 0x0f7c8a,
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      line.rotation.x = -Math.PI / 2;
      line.position.set(at.x, Y.canal + 0.03, at.z);
      rangeG.add(line);
    }
    const kind = isRadar(k) ? "radar" : /^DC-/.test(k) ? "dc" : "office";
    M.label = mLabel(
      "ml-site ml-" + kind,
      `<i class="st"></i>${ICON[kind]}<span>${esc(s.title)}</span>`,
      new THREE.Vector3(at.x, at.y + M.top * 0.7, at.z),
      kind === "dc" ? 9 : kind === "radar" ? 6 : 4,
      () => select(s),
      gs.bank === "E" ? 1 : -1,
      "site",
      M,
    );
    M.label.el.title = s.title;
    M.labelH = M.top * 0.7;
    marks[k] = M;
  }

  /* ------------------------------------------------------------ WAN links */
  const wanG = new THREE.Group();
  ms.add(wanG);
  const wanLines = [];
  (function buildWan() {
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
      const a = A.pos.clone(),
        b = B.pos.clone();
      a.y = b.y = 0.6;
      const dist = a.distanceTo(b);
      const off = L.cls === "p1" ? 1 : L.cls === "mpls" ? -1 : 0;
      const mid = a.clone().lerp(b, 0.5);
      mid.y = 2 + dist * 0.14 + off * 1.2;
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(curve.getPoints(48)),
        new THREE.LineBasicMaterial({
          color: C[L.cls] || C.lan,
          transparent: true,
          opacity: 0.75,
        }),
      );
      line.visible = false;
      wanG.add(line);
      byKey[key] = { key, line, links: [L], cls: L.cls, a: A.key, b: B.key };
      wanLines.push(byKey[key]);
    }
  })();
  function showWan() {
    for (const w of wanLines)
      w.line.visible =
        state.wanOn ||
        (state.openKey && (w.a === state.openKey || w.b === state.openKey));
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
    return bad ? "bad" : warn ? "warn" : known ? "ok" : "none";
  }
  /* is this site touched by the console's change set (as opposed to a live alarm)? */
  function siteSim(s) {
    const sim = typeof SIMOV !== "undefined" ? SIMOV : null;
    if (!sim) return false;
    if (s.devices.some((d) => sim.devices.has(d.name))) return true;
    return s.endpoints.some((e) => sim.hosts.has(e.name + "|" + (e.ip || "")));
  }
  function refresh() {
    for (const k in marks) {
      const M = marks[k],
        st = siteStatus(M.s);
      M.status = st;
      M.ring.material.color.setHex(ST_COL[st]);
      if (M.beacon) M.beacon.material.color.setHex(ST_COL[st]);
      M.label.el.style.setProperty("--st", css(ST_COL[st]));
      M.label.el.dataset.st = st;
      if (siteSim(M.s)) M.label.el.dataset.sim = "1";
      else delete M.label.el.dataset.sim;
    }
    for (const w of wanLines) {
      const down = LV.st && w.links.every((L) => linkDown(L));
      w.line.material.color.setHex(down ? ST_COL.bad : C[w.cls] || C.lan);
    }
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
      `<div class="mstat" style="--st:${css(ST_COL[M.status])}"><i></i>${esc(ST_TXT[M.status])}</div>
       ${gs.exact ? "" : `<p class="mnote">Position is approximate. Correct it in data/geo-sites.js.</p>`}
       <div class="mact"><button type="button" data-mnet="${esc(s.key)}">Show in the 3D network</button><a href="https://www.google.com/maps?q=${gs.lat},${gs.lon}" target="_blank" rel="noopener">Open in Google Maps</a></div>`,
    );
    const byKind = {};
    for (const d of s.devices)
      (byKind[d.ghost ? "ghost" : d.kind] =
        byKind[d.ghost ? "ghost" : d.kind] || []).push(d);
    let html = "";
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
  const state = {
    active: false,
    openKey: null,
    net: null,
    cam: null,
    rangeOn: false,
    wanOn: false,
  };
  // the whole canal, Port Said at the top, seen from the south-west
  const HOMEM = {
    pos: new THREE.Vector3(-58, 205, 205),
    tgt: new THREE.Vector3(6, 0, 4),
  };
  const sel = new THREE.Mesh(
    new THREE.RingGeometry(0.97, 1.08, 64),
    new THREE.MeshBasicMaterial({
      color: 0x1b2733,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  sel.rotation.x = -Math.PI / 2;
  sel.visible = false;
  ms.add(sel);

  function openSite(s, opts) {
    const M = marks[s.key];
    if (!M) return false;
    state.openKey = s.key;
    current = null;
    panel.classList.add("open");
    $("#hint").style.opacity = 0;
    $("#results").style.display = "none";
    $("#rail").classList.remove("open");
    document
      .querySelectorAll("#sites button")
      .forEach((b) => b.classList.toggle("on", b.dataset.site === s.key));
    renderSiteMap(s);
    pbody.scrollTop = 0;
    sel.visible = true;
    sel.position.set(M.pos.x, Y.canal + 0.05, M.pos.z);
    showWan();
    if (!(opts && opts.stay)) {
      const t = new THREE.Vector3(M.pos.x, 0.8, M.pos.z),
        dist = /^DC-|^CC-/.test(s.key) ? 14 : 11;
      startTween(
        t
          .clone()
          .add(
            new THREE.Vector3(0.5, 0.5, 0.7).normalize().multiplyScalar(dist),
          ),
        t,
        1300,
      );
    }
    return true;
  }
  // fly the camera into a site's tower or building, for the hand-over to the site view
  function dive(s, dur) {
    const M = marks[s.key];
    if (!M) return false;
    closeSite();
    const t = new THREE.Vector3(M.pos.x, M.top * M.scale * 0.35, M.pos.z);
    const dir = camera.position.clone().sub(controls.target);
    dir.y = Math.max(dir.y, dir.length() * 0.6);
    dir.normalize();
    startTween(t.clone().add(dir.multiplyScalar(0.9)), t, dur);
    return true;
  }
  // back on the map: pull out from a site and mark it
  function focus(s) {
    const M = marks[s.key];
    if (!M) return;
    state.openKey = s.key;
    sel.visible = true;
    sel.position.set(M.pos.x, Y.canal + 0.05, M.pos.z);
    showWan();
    const t = new THREE.Vector3(M.pos.x, 0.8, M.pos.z);
    startTween(
      t
        .clone()
        .add(new THREE.Vector3(0.5, 0.55, 0.7).normalize().multiplyScalar(22)),
      t,
      1300,
    );
  }
  function closeSite() {
    state.openKey = null;
    sel.visible = false;
    showWan();
  }

  // legend, hint and toggles for this view
  MODE_TXT.map =
    "<b>Map.</b> Every site where it is on the canal. Click a radar or a building to zoom inside it and see its physical topology.";
  LEG.map = [
    "Site status",
    [
      [css(ST_COL.ok), ST_TXT.ok],
      [css(ST_COL.warn), ST_TXT.warn],
      [css(ST_COL.bad), ST_TXT.bad],
      [css(ST_COL.none), ST_TXT.none],
    ],
  ];
  const seg = document.querySelector('#modes .seg[aria-label="View"]');
  seg.insertAdjacentHTML(
    "afterbegin",
    `<button type="button" data-mode="map" aria-pressed="false">Map</button>`,
  );
  seg
    .querySelector('[data-mode="map"]')
    .addEventListener("click", () => setMode("map"));
  $(".dock .tg").insertAdjacentHTML(
    "beforeend",
    `<button class="chip mapOnly" id="tWan" type="button" aria-pressed="false">WAN links</button><button class="chip mapOnly" id="tRange" type="button" aria-pressed="false">10 km rings</button>`,
  );
  $("#tRange").addEventListener("click", (ev) => {
    state.rangeOn = !state.rangeOn;
    rangeG.visible = state.rangeOn;
    ev.currentTarget.setAttribute("aria-pressed", state.rangeOn);
  });
  $("#tWan").addEventListener("click", (ev) => {
    state.wanOn = !state.wanOn;
    showWan();
    ev.currentTarget.setAttribute("aria-pressed", state.wanOn);
  });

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
    controls.minDistance = 3;
    $("#tSpin").setAttribute("aria-pressed", "false");
    $("#hint").innerHTML = MODE_TXT.map;
    $("#hint").style.opacity = 1;
    $("#legT").textContent = LEG.map[0];
    $("#leg").innerHTML = LEG.map[1]
      .map(([c, t]) => `<li class="dot" style="--c:${c}"><i></i>${esc(t)}</li>`)
      .join("");
    $("#home").textContent = "Whole map";
    if (state.cam) {
      camera.position.copy(state.cam.pos);
      controls.target.copy(state.cam.tgt);
    } else {
      camera.position.set(HOMEM.pos.x - 40, 320, HOMEM.pos.z + 140);
      controls.target.copy(HOMEM.tgt);
      startTween(HOMEM.pos, HOMEM.tgt, 1800);
    }
    refresh();
  }
  function leave() {
    if (!state.active) return;
    state.cam = { pos: camera.position.clone(), tgt: controls.target.clone() };
    state.active = false;
    closeSite();
    tween = null;
    controls.minDistance = 6;
    document.body.classList.remove("is-map");
    $("#home").textContent = "Whole canal";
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

  /* ------------------------------------------------------------ frame */
  const pv = new THREE.Vector3();
  let acc = 0;
  function tick(dt) {
    const far = camera.position.distanceTo(controls.target);
    if (!REDUCED && !CALM) {
      for (const k in marks) {
        const M = marks[k];
        if (M.head && !M.s.ghost) {
          M.head.rotation.y += dt * 2.1;
          M.sweep.rotation.y = M.head.rotation.y;
        }
      }
      for (const m of mships) {
        const d = m.userData;
        d.u = (d.u + d.dir * d.v * dt * 8 + 1) % 1;
        const p = canalCurve.getPointAt(d.u),
          t = canalCurve.getTangentAt(d.u);
        m.position.set(
          p.x + (d.dir > 0 ? 0.18 : -0.18) * t.z,
          Y.canal + 0.06,
          p.z - (d.dir > 0 ? 0.18 : -0.18) * t.x,
        );
        m.lookAt(p.x + t.x * d.dir, Y.canal + 0.06, p.z + t.z * d.dir);
      }
    }
    // models keep a readable size: near-true scale up close, enlarged from afar
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 240);
    for (const k in marks) {
      const M = marks[k];
      const s = Math.min(
        1.25,
        Math.max(0.16, camera.position.distanceTo(M.pos) / 95),
      );
      if (Math.abs(s - M.scale) > 0.004) {
        M.scale = s;
        M.grp.scale.setScalar(s);
        M.label.pos.y = M.pos.y + M.labelH * s;
      }
      M.ring.material.opacity = M.status === "bad" ? 0.35 + 0.65 * pulse : 0.9;
      if (M.beacon && M.status === "bad") M.beacon.visible = pulse > 0.3;
      else if (M.beacon) M.beacon.visible = true;
    }
    if (sel.visible) {
      const M = marks[state.openKey];
      sel.scale.setScalar((M.foot + 0.75) * M.scale);
    }
    // shadows only matter close up: keep the shadow box around the view
    const hb = Math.min(70, Math.max(8, far * 0.6));
    const sc = sunM.shadow.camera;
    if (Math.abs(sc.right - hb) > 0.5) {
      sc.left = -hb;
      sc.right = hb;
      sc.top = hb;
      sc.bottom = -hb;
      sc.near = 1;
      sc.far = 400;
      sc.updateProjectionMatrix();
    }
    sunM.target.position.copy(controls.target);
    sunM.position.copy(controls.target).add(new THREE.Vector3(40, 90, 30));
    // the WAN bundle is overview furniture: it fades away as the camera moves in,
    // so it never crosses the towers and the labels of a close-up
    const wanA = state.wanOn ? 1 : Math.max(0, Math.min(1, (far - 45) / 55));
    for (const wl of wanLines) wl.line.material.opacity = 0.75 * wanA;
    acc += dt;
    if (acc > 2) {
      acc = 0;
      refresh();
    }
    // labels: keep each pill clear of the model it names, of the other models,
    // of the fixed chrome and of the viewport edge, then of the labels already placed
    const w = innerWidth,
      h = innerHeight;
    const hud = hudBoxes();
    const boxes = [];
    for (const k in marks) {
      const b = screenBox(marks[k]);
      if (b) boxes.push(b);
    }
    const placed = [];
    const order = mLabels.slice().sort((a, b) => b.prio - a.prio || a.seq - b.seq);
    const farOff = far < 70; // place names belong to the overview, not to a close-up
    for (const L of order) {
      pv.copy(L.pos).project(camera);
      let on = pv.z < 1 && Math.abs(pv.x) < 1.15 && Math.abs(pv.y) < 1.15;
      if (!on || (L.kind === "place" && farOff) || (L.prio === 2 && far > 420)) {
        hideLabel(L);
        continue;
      }
      const x = ((pv.x + 1) / 2) * w,
        y = ((1 - pv.y) / 2) * h;
      if (!L.w) {
        L.el.style.display = "";
        L.w = L.el.offsetWidth || 80;
        L.h = L.el.offsetHeight || 18;
      }
      const b = L.mark ? boxes.find((q) => q.m === L.mark) : null;
      const cands = b ? siteCands(L, b) : placeCands(L, x, y);
      let rect = null,
        anchor = null;
      for (const c of cands) {
        const r = clampRect(c, L, w, h);
        if (!r) continue;
        if (hitsAny(r, placed, 3) || hitsBoxes(r, boxes, L.mark) || hitsAny(r, hud, 2)) continue;
        rect = r;
        anchor = b;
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
      if (L.line) drawLeader(L, rect, anchor);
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
      L.dot.setAttribute("cx", -10);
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
    L.dot.setAttribute("cx", ax.toFixed(1));
    L.dot.setAttribute("cy", ay.toFixed(1));
  }
  // the fixed chrome: labels never sit under a panel, the rail or the legend
  const HUD_SEL = ["#brand", "#search", "#modes", "#rail", ".dock", "#live", "#home", "#hint", "#panel", "#isoBar"];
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
    // towers in front can cover the base of the next site: take the site whose base is nearest the ray
    const hs = ray.intersectObjects(pickM, false);
    let best = null,
      bd = 1e9;
    for (const hh of hs) {
      const M = hh.object.userData.obj,
        d = ray.ray.distanceSqToPoint(M.pos);
      if (d < bd) {
        bd = d;
        best = M;
      }
    }
    return best;
  }
  function home() {
    if (panel.classList.contains("open")) panel.classList.remove("open");
    closeSite();
    startTween(HOMEM.pos, HOMEM.tgt, 1300);
  }

  panel.addEventListener("click", (ev) => {
    const t = ev.target.closest("button");
    if (!t) return;
    if (t.dataset.mnet) {
      const s = sites[t.dataset.mnet];
      setMode("physical");
      return select(s);
    }
    if (t.dataset.mep) {
      const s = sites[state.openKey],
        e = s && s.epMap[t.dataset.mep];
      if (!e) return;
      setMode("physical");
      return select(e);
    }
    if (t.id === "px" && state.active) closeSite();
  });

  return {
    scene: ms,
    marks,
    get active() {
      return state.active;
    },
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
    const keep = new Set([s.group, grid, hl, packet]);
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
    document.body.classList.add("is-site");
    $("#isoTxt").innerHTML =
      `Inside <b>${esc(s.title)}</b> · physical topology`;
    bar.hidden = false;
    $("#home").textContent = "Whole map";
    labelsDirty = true;
  }
  function unisolate() {
    if (!ISO.s) return;
    for (const o of ISO.saved) o.visible = true;
    ISO.saved = [];
    for (const L of labelList) L.isoHide = false;
    ISO.s = null;
    document.body.classList.remove("is-site");
    bar.hidden = true;
    $("#home").textContent = "Whole canal";
    labelsDirty = true;
  }
  // the view that frames a whole site from above and in front
  function siteView(s) {
    const c = s.center.clone(),
      d = Math.max(24, s.size * 1.55);
    return {
      pos: c
        .clone()
        .add(new THREE.Vector3(0.45, 0.62, 0.78).normalize().multiplyScalar(d)),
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
      if (o.mapSite) return enterSite(o.s);
      if (o.devices) return enterSite(o);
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
  }
  window.__map = MAP;
  window.__site = {
    enter: enterSite,
    exit: exitSite,
    get current() {
      return ISO.s;
    },
  };
}
