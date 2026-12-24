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
scene.add(new THREE.AmbientLight(PLAIN ? 0xffffff : 0x8fb4e8, PLAIN ? 0.95 : 0.75));
const sun = new THREE.DirectionalLight(0xffffff, 0.85);
sun.position.set(80, 160, 60);
scene.add(sun);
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
function faceTexture(d) {
  const cv = document.createElement("canvas");
  cv.width = 256;
  cv.height = 64;
  const g = cv.getContext("2d");
  g.fillStyle = "#0a1626";
  g.fillRect(0, 0, 256, 64);
  const n = Math.max(d.ports.length, 4),
    cols = Math.ceil(n / 2),
    w = 236 / cols;
  d.ports.forEach((p, i) => {
    const x = 10 + Math.floor(i / 2) * w,
      y = i % 2 ? 36 : 12;
    g.fillStyle = p._shut
      ? "#ff3b30"
      : p.st === "Active"
        ? "#3ee58f"
        : p.st === "Backup"
          ? "#ffc857"
          : p.t === "sfp"
            ? "#0a1626"
            : "#1b3350";
    if (p.st !== "Spare" || p._shut) {
      g.shadowColor = g.fillStyle;
      g.shadowBlur = 6;
    } else g.shadowBlur = 0;
    g.fillRect(x + 1, y, Math.max(2, w - 2.5), 16);
    if (p.t === "sfp" || p.t === "sfp+" || p.t === "shared") {
      g.shadowBlur = 0;
      g.strokeStyle = "#8fb4e8";
      g.lineWidth = 1.5;
      g.strokeRect(x + 1.5, y + 0.5, Math.max(2, w - 3.5), 15);
    }
  });
  const t = new THREE.CanvasTexture(cv);
  t.anisotropy = 4;
  return t;
}
const edgeMat = {};
function deviceMesh(d) {
  const k = KIND[d.kind],
    col = k.color;
  let geo;
  if (d.kind === "router") geo = new THREE.CylinderGeometry(1.25, 1.25, 0.7, 28);
  else if (d.kind === "fw") geo = new THREE.BoxGeometry(3, 0.95, 1.7);
  else if (d.kind === "ghost") geo = new THREE.OctahedronGeometry(1.1);
  else if (d.kind === "ext") geo = new THREE.BoxGeometry(3, 1.3, 3);
  else if (d.kind === "ctrl") geo = new THREE.IcosahedronGeometry(0.95, 1);
  else geo = new THREE.BoxGeometry(d.ports.length > 30 ? 4.4 : 3.6, 0.6, 1.7);
  const body = new THREE.MeshStandardMaterial({
    color: PLAIN ? col : 0x0e2038,
    emissive: PLAIN ? 0x000000 : col,
    emissiveIntensity: PLAIN ? 1 : d.ghost ? 0.12 : 0.22,
    metalness: PLAIN ? 0.1 : 0.5,
    roughness: PLAIN ? 0.7 : 0.4,
    transparent: !!d.ghost,
    opacity: d.ghost ? 0.55 : 1,
  });
  let mat = body;
  if (d.kind === "asw" || d.kind === "usw") {
    const tx = faceTexture(d);
    const f = new THREE.MeshBasicMaterial({ map: tx });
    mat = [body, body, f, body, f, body];
  }
  const m = new THREE.Mesh(geo, mat);
  edgeMat[col] =
    edgeMat[col] || new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.9 });
  d.edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), edgeMat[col]);
  m.add(d.edges);
  d.body = body;
  // logical look: a CE is three routing instances, a FortiGate is two VDOMs
  const layers =
    d.kind === "router"
      ? [
          [VC.vpn500, -0.42],
          [VC.vpn1, 0],
          [VC.vpn0, 0.42],
        ]
      : d.kind === "fw"
        ? [
            [VC.service, -0.33],
            [VC.transport, 0.33],
          ]
        : null;
  if (layers) {
    const g = new THREE.Group();
    for (const [c, y] of layers) {
      const lg =
        d.kind === "router"
          ? new THREE.CylinderGeometry(1.35, 1.35, 0.34, 28)
          : new THREE.BoxGeometry(3.1, 0.56, 1.8);
      const lm = new THREE.Mesh(
        lg,
        new THREE.MeshStandardMaterial({
          color: c,
          emissive: c,
          emissiveIntensity: 0.45,
          roughness: 0.5,
          metalness: 0.1,
        })
      );
      lm.position.y = y;
      g.add(lm);
    }
    g.visible = false;
    m.add(g);
    d.stack = g;
  }
  if (d.hidden) m.visible = false;
  m.userData.obj = d;
  d.mesh = m;
  pick.push(m);
  return m;
}

const epGeo = new THREE.BoxGeometry(0.8, 0.5, 0.8);
const dummy = new THREE.Object3D();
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
  const W = Math.max(maxRow * 5.4, cols * 1.5) + 4,
    Dp = 6 + rows * 1.5 + (rows ? 2 : 0);
  s.size = Math.max(W, Dp);
  s.top = 3.4 * order.length + 2;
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
  g.add(pm);
  pm.userData.obj = s;
  pick.push(pm);
  g.add(
    new THREE.LineSegments(
      new THREE.EdgesGeometry(pm.geometry),
      new THREE.LineBasicMaterial({ color: s.c, transparent: true, opacity: s.ghost ? 0.35 : 0.85 })
    )
  );
  // network tower
  const zT = -Dp / 2 + 3;
  order.forEach((t, ti) => {
    const row = tiers[t];
    row.sort((a, b) => a.name.localeCompare(b.name));
    row.forEach((d, i) => {
      const m = deviceMesh(d);
      m.position.set((i - (row.length - 1) / 2) * 5.4, 3.2 + ti * 3.4, zT);
      g.add(m);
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
  // endpoints
  if (n) {
    s.endpoints.sort(
      (a, b) => String(a.role).localeCompare(String(b.role)) || a.name.localeCompare(b.name)
    );
    const im = new THREE.InstancedMesh(
      epGeo,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: PLAIN ? 0x000000 : 0x223344,
        emissiveIntensity: 0.6,
        roughness: 0.5,
        metalness: PLAIN ? 0 : 0.2,
      }),
      n
    );
    const col = new THREE.Color(),
      lp = [],
      lc = [];
    s.endpoints.forEach((e, i) => {
      const r = Math.floor(i / cols),
        c = i % cols;
      const inRow = Math.min(cols, n - r * cols);
      dummy.position.set((c - (inRow - 1) / 2) * 1.5, 0.45, zT + 4.5 + r * 1.5);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
      e.color = roleColor(e.role);
      im.setColorAt(i, col.setHex(e.color));
      e.pos = dummy.position.clone().add(g.position);
      e.idx = i;
      e.im = im;
      for (const cn of e.conns) {
        if (cn.port.st !== "Active") continue;
        const a = dummy.position,
          b = cn.dev.mesh.position;
        lp.push(a.x, a.y + 0.25, a.z, b.x, b.y - 0.3, b.z);
        col.setHex(e.color);
        lc.push(col.r, col.g, col.b, col.r, col.g, col.b);
      }
    });
    im.userData.site = s;
    g.add(im);
    pick.push(im);
    s.im = im;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(lp, 3));
    lg.setAttribute("color", new THREE.Float32BufferAttribute(lc, 3));
    s.epLines = new THREE.LineSegments(
      lg,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.22,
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
  L.obj.userData.obj = L;
  pick.push(L.obj);
}
function curveOf(L) {
  const a = L.a.pos,
    b = L.b.pos,
    d = a.distanceTo(b);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  mid.y = Math.max(a.y, b.y) + (L.inter ? 6 + d * 0.22 : 0);
  return L.inter ? new THREE.QuadraticBezierCurve3(a, mid, b) : new THREE.LineCurve3(a, b);
}
for (const L of links) {
  const col = C[L.cls],
    cv = curveOf(L);
  L.curve = cv;
  let o;
  if (L.backup) {
    o = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(cv.getPoints(L.inter ? 40 : 1)),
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
    const m = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.9 });
    o = new THREE.Line(new THREE.BufferGeometry().setFromPoints([L.a.pos, L.b.pos]), m);
    scene.add(o);
    linkMats.push(m);
    m.userData = { base: 0.9 };
  }
  L.obj = o;
}

// every live cable can be clicked
for (const L of links) linkPickable(L);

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
function hlCurve(curve, color, inter) {
  const m = new THREE.Mesh(
    new THREE.TubeGeometry(
      curve,
      inter ? 56 : 2,
      inter ? (PLAIN ? 0.13 : 0.2) : PLAIN ? 0.09 : 0.12,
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
function setDim(on) {
  for (const m of linkMats) m.opacity = on ? m.userData.base * 0.18 : m.userData.base;
  for (const k in sites) if (sites[k].epLines) sites[k].epLines.material.opacity = on ? 0.06 : 0.22;
}
