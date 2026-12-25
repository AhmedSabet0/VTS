/* three.js scene: sites, devices, cables, hosts, labels */
"use strict";

/* ---------------------------------------------------------------- scene */
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
} catch (e) {
  $("#err").style.display = "grid";
  throw new Error("WebGL is not available, the 3D view cannot start");
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
$("#stage").appendChild(renderer.domElement);
const ADD = PLAIN ? THREE.NormalBlending : THREE.AdditiveBlending;
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(PLAIN ? 0xe3f0f8 : 0x050b16, PLAIN ? 0.0016 : 0.0028);
const camera = new THREE.PerspectiveCamera(46, 1, 0.5, 1500);
const controls = new THREE.OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.49;
controls.minDistance = 6;
controls.maxDistance = 420;
controls.autoRotateSpeed = 0.35;
const HOME = { pos: new THREE.Vector3(78, 100, 138), tgt: new THREE.Vector3(-38, 0, 0) };
camera.position.set(260, 240, 300);
controls.target.copy(HOME.tgt);
scene.add(new THREE.AmbientLight(PLAIN ? 0xf4f9fd : 0x8fb4e8, PLAIN ? 0.68 : 0.75));
const sun = new THREE.DirectionalLight(0xffffff, PLAIN ? 0.6 : 0.85);
sun.position.set(80, 160, 60);
scene.add(sun, sun.target);
/* Shadows are drawn once for the site in view, not on every frame: nothing in a site moves. */
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.03;
sun.shadow.radius = 5;
function shadeSite(s) {
  sun.castShadow = !!s;
  if (!s) return;
  const c = sun.shadow.camera,
    r = s.size * 0.62 + 3;
  sun.target.position.set(s.pos[0], 0, s.pos[1]);
  sun.position.set(s.pos[0] + 34, 70, s.pos[1] + 56);
  c.left = c.bottom = -r;
  c.right = c.top = r;
  c.near = 20;
  c.far = 190;
  c.updateProjectionMatrix();
  sun.target.updateMatrixWorld();
  renderer.shadowMap.needsUpdate = true;
}
const rim = new THREE.DirectionalLight(PLAIN ? 0xffffff : 0x2fe0d0, PLAIN ? 0.15 : 0.5);
rim.position.set(-120, 60, -80);
scene.add(rim);

// ground grid + canal
const grid = new THREE.GridHelper(
  700,
  100,
  PLAIN ? 0xa9cbe2 : 0x16365c,
  PLAIN ? 0xcfe3f1 : 0x0c1f38
);
grid.position.y = -0.3;
grid.material.transparent = true;
grid.material.opacity = 0.55;
scene.add(grid);
const canalX = 4,
  canalW = 9;
(function canal() {
  const cv = document.createElement("canvas");
  cv.width = 8;
  cv.height = 256;
  const g = cv.getContext("2d");
  const gr = g.createLinearGradient(0, 0, 0, 256);
  const cc = PLAIN ? "150,195,230" : "47,224,208";
  gr.addColorStop(0, `rgba(${cc},0)`);
  gr.addColorStop(0.12, `rgba(${cc},${PLAIN ? 1 : 0.55})`);
  gr.addColorStop(0.88, `rgba(${cc},${PLAIN ? 1 : 0.55})`);
  gr.addColorStop(1, `rgba(${cc},0)`);
  g.fillStyle = gr;
  g.fillRect(0, 0, 8, 256);
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(canalW, 250),
    new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(cv),
      transparent: true,
      opacity: PLAIN ? 0.9 : 0.34,
      depthWrite: false,
      blending: ADD,
    })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.set(canalX, -0.2, 0);
  scene.add(m);
  for (const s of [-1, 1]) {
    const l = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(canalX + (s * canalW) / 2, -0.15, -112),
        new THREE.Vector3(canalX + (s * canalW) / 2, -0.15, 112),
      ]),
      new THREE.LineBasicMaterial({
        color: PLAIN ? 0x6f9fc8 : C.canal,
        transparent: true,
        opacity: 0.6,
      })
    );
    scene.add(l);
  }
})();
// vessels: the traffic this network exists to watch
const ships = [];
for (let i = 0; i < (CALM ? 0 : 7); i++) {
  const dir = i % 2 ? 1 : -1;
  const m = new THREE.Mesh(
    new THREE.BoxGeometry(0.9, 0.35, 3.2),
    new THREE.MeshBasicMaterial({
      color: PLAIN ? (dir > 0 ? 0x34495e : 0x6b7c8f) : dir > 0 ? 0xffffff : 0xffe2a8,
    })
  );
  m.position.set(canalX + dir * 1.9, 0.1, -105 + i * 31);
  m.userData = { dir, v: 2.2 + (i % 3) * 0.5 };
  scene.add(m);
  ships.push(m);
}

const pick = []; // meshes the pointer can hit
const labelsEl = $("#labels");
const labelList = [];
function addLabel(cls, html, pos, color, onClick) {
  const el = document.createElement(onClick ? "button" : "div");
  el.className = "lb " + cls;
  el.innerHTML = html;
  el.style.setProperty("--c", css(color));
  if (onClick) {
    el.type = "button";
    el.addEventListener("click", onClick);
    el.style.cursor = "pointer";
  }
  labelsEl.appendChild(el);
  const L = { el, pos, show: true };
  labelList.push(L);
  return L;
}
/* what the pointer hits and what a label is placed against: one box per device, not drawn itself.
   The model (scene/devices.js) hangs under it. */
const hitMat = new THREE.MeshBasicMaterial({ visible: false });
function deviceMesh(d) {
  const model = DEVICE.build(d),
    { W, H, D } = d.dim;
  const m = new THREE.Mesh(new THREE.BoxGeometry(W + 0.3, H + 0.16, D + 0.1), hitMat);
  m.add(model);
  // logical look: a CE is three routing instances, a FortiGate is two VDOMs
  const layers =
    d.kind === "router"
      ? [VC.vpn500, VC.vpn1, VC.vpn0]
      : d.kind === "fw"
        ? [VC.service, VC.transport]
        : null;
  if (layers) {
    d.stack = DEVICE.layers(layers, W, D);
    d.stack.visible = false;
    m.add(d.stack);
  }
  if (d.hidden) m.visible = false;
  m.userData.obj = d;
  d.mesh = m;
  pick.push(m);
  return m;
}

const COL_W = 5.4, // between two racks
  ROW_H = 2.55, // between two devices in a rack
  ROW_0 = 1.35; // the lowest device
const dummy = new THREE.Object3D(),
  EP_OP = 0.5;
/* the cable of a host: out of its port, down the front of the rack, along the floor to the host.
   Points in world space, with the corners rounded. */
function hostRun(e, d, port) {
  const o = DEVICE.portAt(d, port && port.p).add(d.pos),
    k = d.ports.indexOf(port),
    f = 0.13 + ((k + 40) % 9) * 0.012,
    front = o.z > d.pos.z,
    z = d.pos.z + d.dim.D / 2 + 0.42 + (k % 4) * 0.06;
  const pts = [o.clone()];
  let x = o.x;
  if (!front || !d.low) {
    // from the back, or over other devices: go round by the side of the rack
    x = d.pos.x + (e.pos.x < d.pos.x ? -1 : 1) * (2.56 + (k % 5) * 0.03);
    const z1 = front ? z : o.z - 0.2;
    pts.push(new THREE.Vector3(o.x, o.y, z1), new THREE.Vector3(x, o.y - 0.05, z1));
    if (!front) pts.push(new THREE.Vector3(x, o.y - 0.05, z));
  } else pts.push(new THREE.Vector3(x, o.y - 0.06, z));
  const lane = e.pos.x + ((k % 7) - 3) * 0.03,
    zl = d.pos.z + 2.6 + (k % 12) * 0.07;
  pts.push(
    new THREE.Vector3(x, f, z),
    new THREE.Vector3(x, f, zl),
    new THREE.Vector3(lane, f, zl),
    new THREE.Vector3(lane, f, e.pos.z - 0.3),
    new THREE.Vector3(e.pos.x, 0.3, e.pos.z - 0.1)
  );
  return DEVICE.bend(pts, 0.28);
}
// the same run as a curve, for a highlight or a packet to follow
const hostCurve = (e, d, port) => DEVICE.along(hostRun(e, d, port));
function buildSite(s) {
  const g = new THREE.Group();
  g.position.set(s.pos[0], 0, s.pos[1]);
  scene.add(g);
  s.group = g;
  const tiers = {};
  s.devices.forEach((d) => (tiers[KIND[d.kind].tier] = tiers[KIND[d.kind].tier] || []).push(d));
  const order = Object.keys(tiers)
    .map(Number)
    .sort((a, b) => a - b);
  const n = s.endpoints.length,
    cols = n ? Math.max(4, Math.ceil(Math.sqrt(n * 2.4))) : 0,
    rows = cols ? Math.ceil(n / cols) : 0;
  const maxRow = Math.max(...order.map((t) => tiers[t].length), 1);
  const W = Math.max(maxRow * COL_W, cols * 1.5) + 4,
    Dp = 6 + rows * 1.5 + (rows ? 2 : 0);
  s.size = Math.max(W, Dp);
  s.top = ROW_0 + ROW_H * order.length + 0.4;
  // platform
  const pm = new THREE.Mesh(
    new THREE.BoxGeometry(W, 0.3, Dp),
    new THREE.MeshStandardMaterial({
      color: PLAIN ? 0xffffff : 0x0a1a30,
      emissive: PLAIN ? 0x000000 : s.c,
      emissiveIntensity: 0.05,
      metalness: PLAIN ? 0 : 0.2,
      roughness: 0.8,
      transparent: true,
      opacity: s.ghost ? 0.35 : PLAIN ? 0.95 : 0.82,
    })
  );
  pm.position.y = -0.05;
  pm.receiveShadow = true;
  g.add(pm);
  if (!s.ghost) g.add(DEVICE.floor(W, Dp));
  pm.userData.obj = s;
  pick.push(pm);
  g.add(
    new THREE.LineSegments(
      new THREE.EdgesGeometry(pm.geometry),
      new THREE.LineBasicMaterial({ color: s.c, transparent: true, opacity: s.ghost ? 0.35 : 0.85 })
    )
  );
  // the racks: one per column, every row of devices keeps to the same columns
  const zT = -Dp / 2 + 3;
  const racks = {};
  s.rackG = new THREE.Group();
  g.add(s.rackG);
  order.forEach((t, ti) => {
    const row = tiers[t];
    row.sort((a, b) => a.name.localeCompare(b.name));
    row.forEach((d, i) => {
      const m = deviceMesh(d),
        c = Math.floor((maxRow - row.length) / 2) + i;
      m.position.set((c - (maxRow - 1) / 2) * COL_W, ROW_0 + ti * ROW_H, zT);
      g.add(m);
      if (!d.hidden && d.dim.rack) {
        const r = (racks[c] = racks[c] || { x: m.position.x, low: m.position.y, top: 0, shelves: [] });
        r.top = m.position.y + 1;
        if (d.dim.desk) r.shelves.push(m.position.y - d.dim.H / 2 - 0.09);
        d.low = m.position.y === r.low;
      }
      d.pos = new THREE.Vector3().copy(m.position).add(g.position);
      d.label = addLabel(
        "lb-dev",
        esc(d.name.replace(/^(DC|CC|BR)-/, "")) +
          (d.hw && d.hw.model
            ? `<small>${esc(d.hw.model.split(" ")[0])} · ${d.hw.total}p</small>`
            : "") +
          (d.ip ? `<small>${esc(d.ip)}</small>` : ""),
        // clear of the body: at an oblique angle a label 1.1 above the origin still
        // lands on the top face of the device it names
        d.pos.clone().add(new THREE.Vector3(0, 2.6, 0)),
        KIND[d.kind].color
      );
      d.label.dev = d; // the label is placed against its own model on screen
      d.label.show = false;
    });
  });
  for (const c in racks) s.rackG.add(DEVICE.rack(racks[c].x, zT, racks[c].top, racks[c].shelves));
  // endpoints
  if (n) {
    s.endpoints.sort(
      (a, b) => String(a.role).localeCompare(String(b.role)) || a.name.localeCompare(b.name)
    );
    const col = new THREE.Color(),
      lp = [],
      lc = [],
      kinds = {};
    for (const e of s.endpoints) (kinds[(e.shape = HOSTGEO.kind(e))] = kinds[e.shape] || []).push(e);
    s.im = new THREE.Group();
    g.add(s.im);
    for (const k in kinds) {
      const im = new THREE.InstancedMesh(HOSTGEO.geo(k), HOSTGEO.mat, kinds[k].length);
      kinds[k].forEach((e, i) => ((e.im = im), (e.idx = i)));
      im.castShadow = im.receiveShadow = true;
      im.userData.eps = kinds[k];
      s.im.add(im);
      pick.push(im);
    }
    s.endpoints.forEach((e, i) => {
      const r = Math.floor(i / cols),
        c = i % cols;
      const inRow = Math.min(cols, n - r * cols);
      dummy.position.set((c - (inRow - 1) / 2) * 1.5, 0.35, zT + 4.5 + r * 1.5);
      dummy.updateMatrix();
      e.im.setMatrixAt(e.idx, dummy.matrix);
      e.color = roleColor(e.role);
      e.im.setColorAt(e.idx, col.setHex(e.color));
      e.pos = dummy.position.clone().add(g.position);
      for (const cn of e.conns) {
        if (cn.port.st !== "Active") continue;
        const pts = hostRun(e, cn.dev, cn.port);
        for (let j = 1; j < pts.length; j++)
          for (const q of [pts[j - 1], pts[j]]) {
            lp.push(q.x - g.position.x, q.y, q.z - g.position.z);
            lc.push(col.r, col.g, col.b);
          }
      }
    });
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(lp, 3));
    lg.setAttribute("color", new THREE.Float32BufferAttribute(lc, 3));
    s.epLines = new THREE.LineSegments(
      lg,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: EP_OP,
        depthWrite: false,
      })
    );
    g.add(s.epLines);
  }
  s.center = new THREE.Vector3(s.pos[0], s.top * 0.4, s.pos[1]);
  s.label = addLabel(
    "lb-site",
    `<i></i>${esc(s.title)}<span class="sub"></span>`,
    new THREE.Vector3(s.pos[0], s.top + 1.5, s.pos[1] - Dp / 2 + 3),
    s.c,
    () => select(s)
  );
  s.label.site = s;
}
Object.values(sites).forEach(buildSite);
for (const k in sites) {
  const m = {};
  for (const d of sites[k].devices)
    if (["usw", "asw", "fw"].includes(d.kind) && /0[12]$/.test(d.name))
      (m[d.name.slice(0, -1)] = m[d.name.slice(0, -1)] || []).push(d);
  for (const b in m)
    if (m[b].length === 2) {
      const [x, y] = m[b].sort((a, c) => a.name.localeCompare(c.name));
      x.twin = y;
      y.twin = x;
      x.primary = true;
      x.lposW = y.lposW = x.pos.clone().add(y.pos).multiplyScalar(0.5);
      x.lp0 = x.mesh.position.clone();
      x.lpm = x.mesh.position.clone().add(y.mesh.position).multiplyScalar(0.5);
    }
}

// links
const flowTex = {};
function flow(cls) {
  if (flowTex[cls]) return flowTex[cls];
  const cv = document.createElement("canvas");
  cv.width = 128;
  cv.height = 4;
  const g = cv.getContext("2d");
  if (CALM) {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 128, 4);
    return (flowTex[cls] = new THREE.CanvasTexture(cv));
  }
  const gr = g.createLinearGradient(0, 0, 128, 0);
  const lo = PLAIN ? 0.45 : 0.16;
  gr.addColorStop(0, `rgba(255,255,255,${lo})`);
  gr.addColorStop(0.55, `rgba(255,255,255,${lo + 0.04})`);
  gr.addColorStop(0.8, "rgba(255,255,255,1)");
  gr.addColorStop(1, `rgba(255,255,255,${lo})`);
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 4);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping;
  t.repeat.set(5, 1);
  return (flowTex[cls] = t);
}
const linkMats = [],
  backupGroup = new THREE.Group();
backupGroup.visible = false;
scene.add(backupGroup);
function linkPickable(L) {
  if (L.backup || !L.obj) return;
  L.isLink = true;
  const o = L.wire || L.obj;
  o.userData.obj = L;
  pick.push(o);
}
function curveOf(L) {
  if (!L.inter) return DEVICE.cord(L, cordNo++);
  const a = L.a.pos,
    b = L.b.pos,
    d = a.distanceTo(b);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  mid.y = Math.max(a.y, b.y) + 6 + d * 0.22;
  return new THREE.QuadraticBezierCurve3(a, mid, b);
}
let cordNo = 0;
for (const L of links) {
  const col = C[L.cls],
    cv = curveOf(L);
  L.curve = cv;
  let o;
  if (L.backup) {
    o = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(cv.getPoints(40)),
      new THREE.LineDashedMaterial({
        color: col,
        dashSize: 0.9,
        gapSize: 0.7,
        transparent: true,
        opacity: 0.55,
      })
    );
    o.computeLineDistances();
    backupGroup.add(o);
  } else if (L.casc) {
    const m = new THREE.LineDashedMaterial({
      color: col,
      dashSize: 1.4,
      gapSize: 1,
      transparent: true,
      opacity: 0.9,
    });
    o = new THREE.Line(new THREE.BufferGeometry().setFromPoints(cv.getPoints(48)), m);
    o.computeLineDistances();
    scene.add(o);
    linkMats.push(m);
    m.userData = { base: 0.9 };
  } else if (L.inter) {
    const m = new THREE.MeshBasicMaterial({
      map: flow(L.cls),
      color: col,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: ADD,
    });
    o = new THREE.Mesh(new THREE.TubeGeometry(cv, 56, PLAIN ? 0.08 : 0.16, 6, false), m);
    scene.add(o);
    linkMats.push(m);
    m.userData = { base: 0.85 };
  } else {
    // a patch cord; it is thin, so the pointer is given a line to catch as well
    const m = new THREE.MeshStandardMaterial({ color: col, roughness: 0.5, metalness: 0.05, transparent: true, opacity: 1 });
    o = new THREE.Mesh(new THREE.TubeGeometry(cv, 110, 0.034, 7, false), m);
    o.castShadow = true;
    L.wire = new THREE.Line(new THREE.BufferGeometry().setFromPoints(cv.points), new THREE.LineBasicMaterial({ visible: false }));
    o.add(L.wire);
    scene.add(o);
    linkMats.push(m);
    m.userData = { base: 1 };
  }
  L.obj = o;
}

// every live cable can be clicked
for (const L of links) linkPickable(L);

/* a line between two things of one site that are not cabled to each other yet, or a cable that is
   there: from the front of one to the front of the other */
function siteCurve(a, b) {
  const L = a.net && b.net && links.find((x) => !x.backup && ((x.a === a && x.b === b) || (x.a === b && x.b === a)));
  if (L && L.curve) return L.a === a ? L.curve : DEVICE.along([...L.curve.points].reverse());
  const end = (o) => (o.dim ? o.pos.clone().add(new THREE.Vector3(0, 0, o.dim.D / 2 + 0.12)) : o.pos.clone());
  const A = end(a),
    B = end(b),
    m = A.clone().lerp(B, 0.5);
  m.z = Math.max(A.z, B.z) + (a.dim && b.dim ? 1.1 : 0);
  if (!(a.dim && b.dim)) m.y = Math.max(A.y, B.y) * 0.7;
  return new THREE.QuadraticBezierCurve3(A, m, B);
}

// selection visuals
const hl = new THREE.Group();
scene.add(hl);
const ring = new THREE.Mesh(
  new THREE.RingGeometry(1.5, 1.75, 48),
  new THREE.MeshBasicMaterial({
    color: WHITE,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false,
  })
);
ring.rotation.x = -Math.PI / 2;
ring.visible = false;
scene.add(ring);
function clearHL() {
  showLL(null);
  while (hl.children.length) {
    const c = hl.children.pop();
    c.geometry.dispose();
  }
}
function hlCurve(curve, color, inter, thin) {
  const m = new THREE.Mesh(
    new THREE.TubeGeometry(
      curve,
      curve.type === "LineCurve3" ? 2 : inter ? 56 : 130,
      inter ? (PLAIN ? 0.13 : 0.2) : thin ? 0.032 : 0.055,
      6,
      false
    ),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.95,
      blending: ADD,
      depthWrite: false,
    })
  );
  hl.add(m);
}
// a frame around a device, kept until the next highlight
function hlFrame(d, color) {
  const f = DEVICE.frame(d, color);
  f.position.copy(curPos(d));
  hl.add(f);
}
function setDim(on) {
  for (const m of linkMats) m.opacity = on ? m.userData.base * 0.18 : m.userData.base;
  for (const k in sites) if (sites[k].epLines) sites[k].epLines.material.opacity = on ? 0.1 : EP_OP;
}
