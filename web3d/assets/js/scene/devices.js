/* Device models: rack routers, switches and firewalls with their real port count.
   The shapes are NetTwin's own; the port layout, the state of each port and the size class come
   from the hardware catalogue (model/hardware.js). A model is a few draw calls: the painted shell,
   one merged mesh for everything screwed onto it, and one instanced mesh for the lights. */
"use strict";

/* ------------------------------------------------------------------ geometry */
class Parts {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.plugs = new Map(); // port: the vertices of its plug
    this.c = new THREE.Color();
  }
  tri(a, b, c, n, hex) {
    this.c.setHex(hex);
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(this.c.r, this.c.g, this.c.b);
    }
  }
  // corners counter-clockwise as seen from the side the normal points to
  quad(a, b, c, d, hex) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
      l = Math.hypot(...n) || 1;
    n[0] /= l;
    n[1] /= l;
    n[2] /= l;
    this.tri(a, b, c, n, hex);
    this.tri(a, c, d, n, hex);
  }
  box(x, y, z, w, h, d, hex) {
    const X = x - w / 2,
      Y = y - h / 2,
      Z = z - d / 2,
      x1 = X + w,
      y1 = Y + h,
      z1 = Z + d;
    this.quad([X, Y, z1], [x1, Y, z1], [x1, y1, z1], [X, y1, z1], hex);
    this.quad([x1, Y, Z], [X, Y, Z], [X, y1, Z], [x1, y1, Z], hex);
    this.quad([x1, Y, z1], [x1, Y, Z], [x1, y1, Z], [x1, y1, z1], hex);
    this.quad([X, Y, Z], [X, Y, z1], [X, y1, z1], [X, y1, Z], hex);
    this.quad([X, y1, z1], [x1, y1, z1], [x1, y1, Z], [X, y1, Z], hex);
    this.quad([X, Y, Z], [x1, Y, Z], [x1, Y, z1], [X, Y, z1], hex);
    return this;
  }
  // a flat rectangle facing the front
  plate(x, y, z, w, h, hex) {
    const a = x - w / 2,
      b = x + w / 2,
      c = y - h / 2,
      d = y + h / 2;
    this.quad([a, c, z], [b, c, z], [b, d, z], [a, d, z], hex);
    return this;
  }
  // an opening: a frame on the front plane, four walls and a floor behind it
  hole(x, y, z, W, H, w, h, deep, frame, wall, floor) {
    const o = [x - W / 2, y - H / 2, x + W / 2, y + H / 2],
      i = [x - w / 2, y - h / 2, x + w / 2, y + h / 2],
      b = z - deep;
    this.quad([o[0], o[1], z], [o[2], o[1], z], [i[2], i[1], z], [i[0], i[1], z], frame);
    this.quad([o[2], o[1], z], [o[2], o[3], z], [i[2], i[3], z], [i[2], i[1], z], frame);
    this.quad([o[2], o[3], z], [o[0], o[3], z], [i[0], i[3], z], [i[2], i[3], z], frame);
    this.quad([o[0], o[3], z], [o[0], o[1], z], [i[0], i[1], z], [i[0], i[3], z], frame);
    this.quad([i[0], i[1], z], [i[2], i[1], z], [i[2], i[1], b], [i[0], i[1], b], wall);
    this.quad([i[2], i[1], z], [i[2], i[3], z], [i[2], i[3], b], [i[2], i[1], b], wall);
    this.quad([i[2], i[3], z], [i[0], i[3], z], [i[0], i[3], b], [i[2], i[3], b], wall);
    this.quad([i[0], i[3], z], [i[0], i[1], z], [i[0], i[1], b], [i[0], i[3], b], wall);
    this.quad([i[0], i[1], b], [i[2], i[1], b], [i[2], i[3], b], [i[0], i[3], b], floor);
    return this;
  }
  // a disc or a ring facing the front (dir 1) or the back (dir -1)
  ring(x, y, z, r0, r1, hex, n = 20, dir = 1) {
    for (let k = 0; k < n; k++) {
      const p = (r, t) => [x + Math.cos(t) * r * dir, y + Math.sin(t) * r, z],
        a = (k / n) * Math.PI * 2,
        b = ((k + 1) / n) * Math.PI * 2;
      if (r0 > 0) this.quad(p(r0, a), p(r1, a), p(r1, b), p(r0, b), hex);
      else this.tri([x, y, z], p(r1, a), p(r1, b), [0, 0, dir], hex);
    }
    return this;
  }
  // a cylinder standing on y0
  drum(x, y0, z, r, h, hex, n = 18, r2) {
    const R = r2 == null ? r : r2;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2,
        b = ((k + 1) / n) * Math.PI * 2;
      const p = (t, y, q) => [x + Math.sin(t) * q, y, z + Math.cos(t) * q];
      this.quad(p(a, y0, r), p(b, y0, r), p(b, y0 + h, R), p(a, y0 + h, R), hex);
      this.tri([x, y0 + h, z], p(a, y0 + h, R), p(b, y0 + h, R), [0, 1, 0], hex);
    }
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

/* ------------------------------------------------------------------ look */
const DEVICE = (() => {
  // soft studio light for the metal to reflect: a bright ceiling, a pale blue room
  let envTex = null;
  function env() {
    if (envTex) return envTex;
    const s = new THREE.Scene();
    const cv = document.createElement("canvas");
    cv.width = 8;
    cv.height = 128;
    const c = cv.getContext("2d"),
      g = c.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.42, "#dcebf5");
    g.addColorStop(0.5, "#b9d3e6");
    g.addColorStop(0.56, "#8fa9bd");
    g.addColorStop(1, "#6d8598");
    c.fillStyle = g;
    c.fillRect(0, 0, 8, 128);
    s.add(new THREE.Mesh(new THREE.SphereGeometry(40, 24, 16), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), side: THREE.BackSide })));
    for (const [x, y, z, w, h] of [[0, 18, 6, 26, 5], [-20, 10, 14, 5, 14], [22, 8, 12, 4, 12]]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      s.add(m);
    }
    const pm = new THREE.PMREMGenerator(renderer);
    envTex = pm.fromScene(s, 0.02).texture;
    pm.dispose();
    return envTex;
  }

  const ST = { on: 0x35e07f, backup: 0xffb52e, shut: 0xff3b30, off: 0x33414d, sys: 0x35e07f, blue: 0x4db4ff };
  /* one look per kind of device, so it can be told from across the room:
     router blue, switch graphite, firewall white with a red front */
  const LOOK = {
    router: { shell: 0x2f6f9f, face: 0x1d2f3d, trim: 0x64b5ea, metal: 0.55, rough: 0.38, mark: "#ffffff" },
    usw: { shell: 0x3a4650, face: 0x222b33, trim: 0x22a7a0, metal: 0.6, rough: 0.4, mark: "#ffffff" },
    asw: { shell: 0x46525d, face: 0x262f38, trim: 0x4b93d6, metal: 0.6, rough: 0.4, mark: "#ffffff" },
    fw: { shell: 0xeef2f5, face: 0xb3262b, trim: 0xb3262b, metal: 0.25, rough: 0.42, mark: "#c0282e" },
    ctrl: { shell: 0xdfe8ef, face: 0x2b3742, trim: 0x388ec7, metal: 0.3, rough: 0.4, mark: "#1f4f78" },
    ext: { shell: 0xe9e4da, face: 0xe9e4da, trim: 0xb9a48f, metal: 0, rough: 0.8, mark: "#6d5f4c" },
    ghost: { shell: 0xb4c3cf, face: 0x8b9ba8, trim: 0x9aa5b1, metal: 0.2, rough: 0.6, mark: "#ffffff" },
  };
  const detail = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.3, roughness: 0.52 });
  const faded = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.3, roughness: 0.52, transparent: true, opacity: 0.28, depthWrite: false });
  const ledMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const ledGeo = new THREE.PlaneGeometry(1, 1);

  // a slab with soft edges, so the light runs along them
  const slabs = {};
  function slab(w, h, d, r = 0.035) {
    const k = [w, h, d, r].join();
    if (slabs[k]) return slabs[k];
    const s = new THREE.Shape(),
      x = w / 2 - r,
      y = h / 2 - r;
    s.moveTo(-x, -y);
    s.lineTo(x, -y);
    s.lineTo(x, y);
    s.lineTo(-x, y);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * r, bevelEnabled: true, bevelSize: r, bevelThickness: r, bevelSegments: 3, curveSegments: 4 });
    g.translate(0, 0, -(d - 2 * r) / 2);
    return (slabs[k] = g);
  }

  // the symbol on the lid, readable from above: arrows for a router and a switch, a shield for a firewall
  const lids = {};
  function lid(kind) {
    const key = kind === "usw" ? "asw" : kind;
    if (lids[key]) return lids[key];
    const cv = document.createElement("canvas");
    cv.width = 512;
    cv.height = 288;
    const c = cv.getContext("2d");
    c.translate(256, 144);
    c.strokeStyle = c.fillStyle = (LOOK[kind] || LOOK.ghost).mark;
    c.lineWidth = 15;
    c.lineCap = "round";
    c.lineJoin = "round";
    const arrow = (x0, y0, x1, y1) => {
      const a = Math.atan2(y1 - y0, x1 - x0);
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      c.moveTo(x1 + Math.cos(a + 2.5) * 34, y1 + Math.sin(a + 2.5) * 34);
      c.lineTo(x1, y1);
      c.lineTo(x1 + Math.cos(a - 2.5) * 34, y1 + Math.sin(a - 2.5) * 34);
      c.stroke();
    };
    if (kind === "router") {
      c.beginPath();
      c.ellipse(0, 0, 128, 112, 0, 0, Math.PI * 2);
      c.stroke();
      arrow(-88, 0, -26, 0);
      arrow(88, 0, 26, 0);
      arrow(0, -22, 0, -78);
      arrow(0, 22, 0, 78);
    } else if (key === "asw") {
      arrow(-20, -78, 150, -78);
      arrow(20, -26, -150, -26);
      arrow(-20, 26, 150, 26);
      arrow(20, 78, -150, 78);
    } else if (kind === "fw") {
      c.beginPath();
      c.moveTo(0, -118);
      c.quadraticCurveTo(52, -84, 100, -84);
      c.quadraticCurveTo(104, 54, 0, 120);
      c.quadraticCurveTo(-104, 54, -100, -84);
      c.quadraticCurveTo(-52, -84, 0, -118);
      c.closePath();
      c.stroke();
      c.lineWidth = 11;
      c.beginPath();
      for (const y of [-34, 14, 62]) {
        const w = y > 40 ? 62 : 92;
        c.moveTo(-w, y);
        c.lineTo(w, y);
      }
      for (const [x, y] of [[0, -78], [-44, -34], [44, -34], [0, 14]]) {
        c.moveTo(x, y);
        c.lineTo(x, y + 46);
      }
      c.stroke();
    } else if (kind === "ctrl") {
      // a hub and what it steers
      for (const [x, y] of [[-120, -70], [120, -70], [-120, 70], [120, 70]]) {
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(x, y);
        c.stroke();
        c.beginPath();
        c.arc(x, y, 24, 0, Math.PI * 2);
        c.fill();
      }
      c.beginPath();
      c.arc(0, 0, 50, 0, Math.PI * 2);
      c.fill();
    } else {
      c.font = "600 170px sans-serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("?", 0, 8);
    }
    const t = new THREE.CanvasTexture(cv);
    t.anisotropy = 8;
    return (lids[key] = new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0.86, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  }

  /* ---------------------------------------------------------------- ports */
  const plugColour = (p) => (p._link ? C[p._link.cls] : p._ep ? roleColor(p._ep.role) : 0x8fb4d0);
  const RJ = { w: 0.2, h: 0.235 },
    SF = { w: 0.265, h: 0.2 };
  function jack(P, L, x, y, z, up, p, cw = RJ.w) {
    // the lamp sits on the outer edge of its row, the opening towards the middle
    const s = up ? 1 : -1;
    P.hole(x, y - s * 0.022, z, cw - 0.012, RJ.h - 0.056, Math.min(0.15, cw - 0.03), 0.125, 0.07, 0xaab6c0, 0x141b21, 0x0a0f13);
    P.plate(x, y - s * 0.022 + s * 0.076, z + 0.001, 0.06, 0.026, 0x10171c);
    P.plate(x, y - s * 0.022 - s * 0.05, z - 0.066, 0.1, 0.014, 0xc8a24a);
    L.push({ p, x, y: y + s * 0.094, z: z + 0.004, w: Math.min(0.15, cw - 0.035), h: 0.034 });
    const used = p.st === "Active" && (p._link || p._ep);
    if (used) {
      P.box(x, y - s * 0.026, z + 0.018, 0.118, 0.092, 0.1, 0xdfe9f0);
      const from = P.pos.length / 3;
      P.box(x, y - s * 0.03, z + 0.105, 0.088, 0.07, 0.1, plugColour(p));
      P.plugs.set(p, [from, P.pos.length / 3]);
    }
    return new THREE.Vector3(x, y - s * 0.03, z + (used ? 0.15 : 0.02));
  }
  function cage(P, L, x, y, z, up, p) {
    const s = up ? 1 : -1;
    P.hole(x, y - s * 0.016, z, SF.w - 0.014, SF.h - 0.05, 0.205, 0.1, 0.07, 0xc7d0d8, 0x1a2228, 0x0b1014);
    L.push({ p, x, y: y + s * 0.08, z: z + 0.004, w: 0.09, h: 0.03 });
    const used = p.st === "Active" && (p._link || p._ep);
    if (used) {
      P.box(x, y - s * 0.016, z + 0.015, 0.185, 0.086, 0.11, 0x9fadb8);
      P.box(x, y - s * 0.016 + 0.052, z + 0.052, 0.12, 0.014, 0.05, 0x2f7fd0);
      const from = P.pos.length / 3;
      P.box(x - 0.042, y - s * 0.02, z + 0.1, 0.05, 0.055, 0.08, plugColour(p));
      P.box(x + 0.042, y - s * 0.02, z + 0.1, 0.05, 0.055, 0.08, plugColour(p));
      P.plugs.set(p, [from, P.pos.length / 3]);
    }
    return new THREE.Vector3(x, y - s * 0.02, z + (used ? 0.14 : 0.02));
  }
  /* lay the ports out in two rows, first number on top, with a gap every six columns, the way a
     front panel is numbered. Returns the width used. */
  function group(P, L, map, list, sfp, x0, z, rows, width) {
    const cw = sfp ? SF.w : width || RJ.w,
      ch = sfp ? SF.h : RJ.h;
    const cols = Math.ceil(list.length / rows),
      xOf = (c) => x0 + cw / 2 + c * cw + (sfp ? 0 : Math.floor(c / 6) * 0.05);
    list.forEach((p, i) => {
      const c = Math.floor(i / rows),
        up = rows === 1 || i % rows === 0,
        y = rows === 1 ? 0 : up ? ch / 2 : -ch / 2;
      map.set(p, (sfp ? cage : jack)(P, L, xOf(c), y, z, up, p, cw));
    });
    const w = xOf(cols - 1) + cw / 2 - x0,
      H = ch * rows;
    // the housing the sockets sit in: its rim, and the filling where a row is one short
    P.box(x0 + w / 2, H / 2 + 0.01, z - 0.036, w + 0.03, 0.02, 0.08, 0x8c99a4);
    P.box(x0 + w / 2, -H / 2 - 0.01, z - 0.036, w + 0.03, 0.02, 0.08, 0x8c99a4);
    P.box(x0 - 0.008, 0, z - 0.036, 0.016, H, 0.08, 0x8c99a4);
    P.box(x0 + w + 0.008, 0, z - 0.036, 0.016, H, 0.08, 0x8c99a4);
    for (let c = 5; !sfp && c < cols - 1; c += 6) P.plate((xOf(c) + xOf(c + 1)) / 2, 0, z, 0.05, H, 0x8c99a4);
    if (list.length % rows) P.plate(xOf(cols - 1), -ch / 2, z, cw, ch, 0x6d7984);
    return w;
  }
  const widthOf = (n, sfp, rows) => {
    const c = Math.ceil(n / rows);
    return sfp ? c * SF.w : c * RJ.w + Math.floor((c - 1) / 6) * 0.05;
  };
  const screw = (P, x, y, z, r = 0.035) => P.ring(x, y, z, 0, r, 0xb9c4cd, 10).plate(x, y, z + 0.002, r * 1.3, r * 0.3, 0x4d5963);
  function vents(P, x0, x1, y0, y1, z, hex, step = 0.075) {
    for (let y = y0 + step / 2, r = 0; y < y1; y += step, r++)
      for (let x = x0 + step / 2 + (r % 2 ? step / 2 : 0); x < x1 - step / 4; x += step) P.ring(x, y, z, 0, step * 0.36, hex, 6);
  }

  /* 48 ports need a wider front than 24 to stay readable. All the racks of a site are as wide as
     its widest switch asks for. */
  const isCopper = (p) => !p.notOnModel && p.t !== "mgmt" && p.t !== "shared" && !/^sfp/.test(p.t || "");
  function rackWidth(s) {
    if (!s) return 4.3;
    if (s.rackW == null) s.rackW = s.devices.some((o) => (o.ports || []).filter(isCopper).length > 30) ? 5.6 : 4.3;
    return s.rackW;
  }

  /* ---------------------------------------------------------------- one device */
  function build(d) {
    if (d.kind === "ext") return building(d);
    const k = LOOK[d.kind] || LOOK.ghost,
      model = (d.hw && d.hw.model) || "";
    const desk = d.kind === "router" && /^ISR/.test(model), // the small branch router stands on a shelf
      modular = d.kind === "router" && !desk;
    const H = d.kind === "fw" ? 0.8 : modular ? 0.92 : desk ? 0.56 : 0.64,
      W = desk ? 3.1 : d.kind === "ctrl" || d.kind === "ghost" ? 4.3 : rackWidth(d.site),
      D = desk ? 1.9 : 2.5;
    const zf = D / 2, // the front plane
      P = new Parts(),
      L = [],
      at = new Map();

    const shell = new THREE.MeshStandardMaterial({
      color: k.shell,
      metalness: k.metal,
      roughness: k.rough,
      envMap: env(),
      envMapIntensity: 0.75,
      transparent: !!d.ghost,
      opacity: d.ghost ? 0.5 : 1,
    });
    const g = new THREE.Group();
    const body = new THREE.Mesh(slab(W, H, D), shell);
    body.castShadow = body.receiveShadow = true;
    g.add(body);

    // front panel, with a strip of the kind's own colour along its foot
    const pw = W - 0.1,
      ph = H - 0.08;
    P.box(0, 0, zf + 0.008, pw, ph, 0.02, k.face);
    P.box(0, -ph / 2 + 0.014, zf + 0.022, pw, 0.028, 0.012, k.trim);
    const z = zf + 0.09; // the sockets stand proud of the panel

    // sort the ports: copper, then fibre; a management port or one the model does not have goes aside
    const rj = [],
      sf = [],
      aux = [];
    for (const p of d.ports || []) {
      if (p.notOnModel || p.t === "mgmt") aux.push(p);
      else if (/^sfp/.test(p.t || "") || p.t === "shared") sf.push(p);
      else rj.push(p);
    }
    const rows = (n) => (n > (desk ? 4 : 2) ? 2 : 1);
    let x;
    if (d.kind === "ghost") x = 0;
    else if (d.kind === "ctrl") {
      // a server that runs the controller: drive bays, and one lamp each
      for (let i = 0; i < 16; i++) {
        const bx = -pw / 2 + 0.36 + (i % 8) * 0.45,
          y = i < 8 ? 0.13 : -0.13;
        P.box(bx, y, zf + 0.026, 0.41, 0.2, 0.03, 0x5b6a77).plate(bx - 0.06, y, zf + 0.043, 0.24, 0.12, 0x1a232b);
        L.push({ sys: "bay", x: bx + 0.15, y, z: zf + 0.045, w: 0.035, h: 0.05 });
      }
      x = pw / 2;
    } else {
      // status lamps on the left, on their own little plate
      x = -pw / 2 + 0.14;
      [["sys", 0.12], ["pwr", 0], ["act", -0.12]].forEach(([n, y]) => {
        P.ring(x, y, zf + 0.0195, 0.024, 0.038, 0x9aa7b2, 12);
        L.push({ sys: n, x, y, z: zf + 0.022, w: 0.042, h: 0.042 });
        P.plate(x + 0.12, y, zf + 0.0195, 0.1, 0.016, d.kind === "fw" ? 0xf0b9bb : 0x7f8d99);
      });
      x += 0.3;
      if (d.kind === "router" || d.kind === "fw") {
        // console socket and USB
        P.hole(x + 0.06, 0.09, zf + 0.03, 0.17, 0.15, 0.13, 0.11, 0.02, 0x4aa3d8, 0x16222b, 0x0a0f13);
        P.hole(x + 0.06, -0.11, zf + 0.03, 0.17, 0.09, 0.13, 0.05, 0.02, 0xb7c2cb, 0x16222b, 0x0a0f13);
        x += 0.3;
      }
    }
    const room = pw / 2 - 0.12;
    if (modular) {
      // two empty module bays, each with a pull bar and thumb screws
      const need = widthOf(rj.length, false, rows(rj.length)) + widthOf(sf.length, true, rows(sf.length)) + 0.3;
      const bay = room - need - x;
      [[0.44, bay * 0.6], [0.44, bay * 0.6]].forEach(([h, w], i) => {
        const y = i ? -0.21 : 0.21,
          w2 = i ? bay - 0.08 : w,
          cx = x + w2 / 2;
        P.box(cx, y, zf + 0.026, w2, h - 0.05, 0.03, 0x5c7488);
        P.box(cx, y, zf + 0.055, w2 * 0.3, 0.05, 0.04, 0xc3ced7);
        screw(P, cx - w2 / 2 + 0.07, y, zf + 0.045, 0.045);
        screw(P, cx + w2 / 2 - 0.07, y, zf + 0.045, 0.045);
      });
      vents(P, x + bay * 0.62, x + bay - 0.06, 0.05, 0.38, zf + 0.0195, 0x0c151c);
      x += bay;
    }
    // the sockets get narrower only when they would not fit beside the uplinks
    const nc = Math.ceil(rj.length / rows(rj.length)),
      free = room - x - (sf.length ? widthOf(sf.length, true, rows(sf.length)) + 0.2 : 0) - Math.floor((nc - 1) / 6) * 0.05,
      pitch = nc ? Math.min(RJ.w, free / nc) : RJ.w;
    if (rj.length) x += group(P, L, at, rj, false, x, z, rows(rj.length), pitch) + 0.1;
    if (sf.length) {
      const w = widthOf(sf.length, true, rows(sf.length));
      const sx = Math.max(x, d.kind === "fw" || desk ? x : room - w - 0.02);
      if (/NM/.test(model)) {
        // the uplinks are a module of their own: a faceplate with a tab
        P.box(sx + w / 2, 0, zf + 0.026, w + 0.16, ph - 0.05, 0.03, 0x55626d);
        screw(P, sx + w + 0.045, -ph / 2 + 0.1, zf + 0.045);
      }
      group(P, L, at, sf, true, sx, z, rows(sf.length));
      x = sx + w + 0.1;
    }
    if (d.kind === "fw" && x < room - 0.3) {
      // a small display and the air intake fill what the ports leave
      const w = room - x;
      if (w > 1.1) {
        P.box(x + 0.32, 0.04, zf + 0.026, 0.52, 0.34, 0.02, 0xe9eef2);
        P.plate(x + 0.32, 0.04, zf + 0.037, 0.46, 0.28, 0x10324a);
        for (let i = 0; i < 4; i++) P.plate(x + 0.2 + i * 0.08, -0.02 + (i % 2 ? 0.03 : 0), zf + 0.038, 0.04, 0.08 + ((i * 7) % 3) * 0.04, 0x5cc3f2);
        x += 0.7;
      }
      vents(P, x, room, -ph / 2 + 0.08, ph / 2 - 0.05, zf + 0.0195, 0x5e1014);
    } else if (!desk && !modular && d.kind !== "ghost" && !sf.length && x < room - 0.4) {
      // an empty slot for an uplink module
      P.box((x + room) / 2, 0, zf + 0.026, room - x, ph - 0.05, 0.03, 0x55626d);
      screw(P, room - 0.08, -ph / 2 + 0.1, zf + 0.045);
    } else if (desk && x < room - 0.2) vents(P, x + 0.05, room, -ph / 2 + 0.07, ph / 2 - 0.04, zf + 0.0195, 0x0c151c);
    // ports that are not on the front: the cable leaves from the back
    aux.forEach((p, i) => at.set(p, new THREE.Vector3(-W / 2 + 0.5 + i * 0.25, 0, -D / 2 - 0.06)));

    if (!desk) {
      // ears that screw to the rack
      for (const s of [-1, 1]) {
        P.box(s * (W / 2 + 0.11), 0, zf - 0.02, 0.24, H, 0.04, d.kind === "fw" ? 0xdfe5ea : k.shell);
        for (const y of [-H / 2 + 0.13, H / 2 - 0.13]) screw(P, s * (W / 2 + 0.13), y, zf + 0.001, 0.045);
      }
    } else for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) P.box(a * (W / 2 - 0.25), -H / 2 - 0.03, b * (D / 2 - 0.25), 0.24, 0.07, 0.24, 0x1b2126);
    // air slots down both sides, a seam and screws on the lid
    for (const s of [-1, 1])
      for (let i = 0; i < 9; i++) P.box(s * (W / 2 + 0.001), 0.02, -D / 2 + 0.35 + i * 0.13, 0.008, H * 0.5, 0.05, 0x10161b);
    const dark = d.kind === "fw" ? 0xb9c4cc : 0x1d272f;
    P.box(0, H / 2, zf - 0.34, W - 0.12, 0.006, 0.014, dark);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.drum(sx * (W / 2 - 0.16), H / 2 - 0.004, sz * (D / 2 - 0.16), 0.04, 0.01, 0xaeb9c2, 8);
    if (desk) for (let i = 0; i < 11; i++) P.box(-W / 2 + 0.42 + i * 0.075, H / 2 + 0.012, -0.05, 0.03, 0.03, D * 0.62, k.shell);
    // the back: two power supplies and the fans
    const zb = -D / 2;
    P.box(0, 0, zb - 0.006, W - 0.12, H - 0.08, 0.014, 0x59656f);
    if (!desk) {
      for (const cx of [W / 2 - 0.55, W / 2 - 1.42]) {
        P.box(cx, 0, zb - 0.025, 0.8, H - 0.14, 0.03, 0x7d8a95);
        P.box(cx - 0.2, 0, zb - 0.05, 0.24, 0.17, 0.03, 0x12181d);
        P.box(cx + 0.24, 0, zb - 0.06, 0.05, H * 0.45, 0.05, 0x2f8f5b);
      }
      for (let i = 0; i < 3; i++) {
        const cx = -W / 2 + 0.5 + i * 0.62,
          r = Math.min(0.25, H / 2 - 0.09);
        P.ring(cx, 0, zb - 0.0135, 0, r, 0x11171c, 20, -1).ring(cx, 0, zb - 0.015, r * 0.94, r * 1.06, 0xaab6c0, 20, -1);
        P.ring(cx, 0, zb - 0.015, 0, r * 0.3, 0x39454f, 12, -1);
        for (const q of [0.45, 0.68]) P.ring(cx, 0, zb - 0.015, r * q, r * (q + 0.05), 0x77848f, 20, -1);
      }
    }
    const parts = new THREE.Mesh(P.build(), d.ghost ? faded : detail);
    parts.castShadow = false;
    parts.receiveShadow = true;
    g.add(parts);

    const sign = new THREE.Mesh(new THREE.PlaneGeometry(desk ? 1.5 : 1.9, desk ? 0.85 : 1.07), lid(d.kind));
    sign.rotation.x = -Math.PI / 2;
    sign.position.set(desk ? 0.55 : 0, H / 2 + 0.006, desk ? 0 : -0.1);
    g.add(sign);

    let leds = null;
    if (L.length) {
      leds = new THREE.InstancedMesh(ledGeo, ledMat, L.length);
      const o = new THREE.Object3D();
      L.forEach((q, i) => {
        o.position.set(q.x, q.y, q.z);
        o.scale.set(q.w, q.h, 1);
        o.updateMatrix();
        leds.setMatrixAt(i, o.matrix);
        leds.setColorAt(i, new THREE.Color(ST.off));
      });
      g.add(leds);
    }
    d.body = shell;
    d.model = g;
    d.dim = { W, H, D, desk, pitch, rack: d.kind !== "ghost" && d.kind !== "ctrl" };
    d._dev = { L, leds, parts, sign, at, plugs: P.plugs, look: "up", oper: null };
    paint(d);
    return g;
  }

  // an outside system: a small building, since what is in it is not ours to draw
  function building(d) {
    const k = LOOK.ext,
      W = 3.2,
      H = 1.7,
      D = 2.4,
      P = new Parts();
    const shell = new THREE.MeshStandardMaterial({ color: k.shell, roughness: k.rough, metalness: 0 });
    const g = new THREE.Group(),
      b = new THREE.Mesh(slab(W, H, D, 0.03), shell);
    P.box(0, H / 2 + 0.04, 0, W + 0.12, 0.08, D + 0.12, 0xc9bda9).box(0.7, H / 2 + 0.2, -0.3, 0.7, 0.26, 0.6, 0xa9b4bd);
    for (const y of [0.38, -0.22]) for (let i = 0; i < 5; i++) if (y > 0 || i !== 2) P.box(-1.2 + i * 0.6, y, D / 2, 0.36, 0.34, 0.03, 0x4d7fa3);
    P.box(0, -H / 2 + 0.3, D / 2, 0.42, 0.6, 0.04, 0x54626d);
    P.box(-1, H / 2 + 0.55, 0.2, 0.05, 1, 0.05, 0x7e8b95);
    const parts = new THREE.Mesh(P.build(), detail);
    for (const m of [b, parts]) m.castShadow = m.receiveShadow = true;
    g.add(b, parts);
    d.body = shell;
    d.model = g;
    d.dim = { W, H, D, desk: false, rack: false };
    d._dev = { L: [], leds: null, parts, sign: new THREE.Object3D(), at: new Map(), look: "up", oper: null };
    return g;
  }

  // a frame around a device: selected, or the colour of what is wrong with it
  function frame(d, hex, t = 0.07) {
    const P = new Parts(),
      w = d.dim.W + (d.dim.rack && !d.dim.desk ? 0.62 : 0.2),
      h = (mode === "logical" && d.stack ? 1.3 : d.dim.H) + 0.18,
      z = d.dim.D + 0.36;
    for (const a of [-1, 1])
      for (const b of [-1, 1]) {
        P.box(0, (a * h) / 2, (b * z) / 2, w + t, t, t, hex);
        P.box((a * w) / 2, 0, (b * z) / 2, t, h, t, hex);
        P.box((a * w) / 2, (b * h) / 2, 0, t, t, z, hex);
      }
    return new THREE.Mesh(P.build(), new THREE.MeshBasicMaterial({ vertexColors: true }));
  }

  /* the logical look of a device that is several routers in one: one slab for each instance */
  function layers(cols, W, D) {
    const g = new THREE.Group(),
      h = cols.length > 2 ? 0.34 : 0.5,
      step = h + 0.08;
    cols.forEach((c, i) => {
      const m = new THREE.Mesh(
        slab(W * 0.82, h, D * 0.82, 0.05),
        new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.18, roughness: 0.42, metalness: 0.15 })
      );
      m.position.y = (i - (cols.length - 1) / 2) * step;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    });
    return g;
  }

  /* where the cable of a port leaves the device, in the device's own space */
  function portAt(d, name) {
    const v = d._dev;
    if (!v) return new THREE.Vector3();
    const want = portKey(String(name || "").replace(" (SFP)", ""));
    for (const [p, q] of v.at) if (portKey(p.p) === want) return q.clone();
    // a port the panel does not show: the cable comes in from behind
    return new THREE.Vector3(0, 0, -d.dim.D / 2 - 0.04);
  }

  // the port a cable end is recorded on
  function portOf(d, name) {
    const want = portKey(String(name || "").replace(" (SFP)", ""));
    return (d.ports || []).find((p) => portKey(p.p) === want) || { p: name, st: "Active" };
  }
  const mouth = (d, p) => {
    const q = d._dev && d._dev.at.get(p);
    return q ? q.clone() : portAt(d, p.p);
  };
  // the plug in a port takes the colour of its cable
  function plug(d, p, hex) {
    const r = d._dev && d._dev.plugs && d._dev.plugs.get(p);
    if (!r) return;
    const a = d._dev.parts.geometry.attributes.color,
      c = new THREE.Color(hex);
    for (let i = r[0]; i < r[1]; i++) a.setXYZ(i, c.r, c.g, c.b);
    a.needsUpdate = true;
  }
  /* the port under a ray, for the pointer: the panel is a flat plane in front of the device */
  function portUnder(d, ray) {
    if (!d._dev || !d.dim || mode === "logical") return null;
    const z = d.pos.z + d.dim.D / 2 + 0.12,
      k = (z - ray.origin.z) / ray.direction.z;
    if (!(k > 0)) return null;
    const x = ray.origin.x + ray.direction.x * k - d.pos.x,
      y = ray.origin.y + ray.direction.y * k - d.pos.y;
    let best = null,
      far = 0.15;
    for (const [p, q] of d._dev.at) {
      if (q.z < 0) continue;
      const m = Math.max(Math.abs(q.x - x), Math.abs(q.y - y));
      if (m < far) (far = m), (best = p);
    }
    return best;
  }

  /* ---------------------------------------------------------------- lights */
  const col = new THREE.Color();
  function stateOf(d, q) {
    const v = d._dev;
    if (v.look === "down") return q.sys === "sys" ? ST.shut : ST.off;
    if (v.look === "cut") return q.sys ? ST.backup : ST.off;
    if (q.sys) return q.sys === "act" ? ST.blue : ST.sys;
    const p = q.p;
    if (p._shut) return ST.shut;
    if (p.st === "Active") return v.oper && v.oper[p.p] === "down" ? ST.shut : ST.on;
    return p.st === "Backup" ? ST.backup : ST.off;
  }
  function paint(d) {
    const v = d._dev;
    if (!v || !v.leds) return;
    v.L.forEach((q, i) => {
      q.c = stateOf(d, q);
      v.leds.setColorAt(i, col.setHex(q.c));
    });
    v.leds.instanceColor.needsUpdate = true;
  }
  /* up, down (no power lamp, ports dark) or cut (alive or not, nobody can tell) */
  function look(d, how, oper) {
    const v = d._dev;
    if (!v || d.ghost) return;
    const same = v.look === how && !oper && !v.oper;
    v.look = how;
    v.oper = oper || null;
    if (same) return;
    v.parts.material = how === "cut" ? faded : detail;
    v.sign.visible = how !== "cut";
    paint(d);
  }
  // traffic: the lamps of live ports flicker on the site in view
  let beat = 0;
  function blink(site, dt) {
    if (REDUCED || CALM || !site) return;
    beat += dt;
    if (beat < 0.09) return;
    beat = 0;
    for (const d of site.devices) {
      const v = d._dev;
      if (!v || !v.leds || !d.mesh.visible || v.look !== "up") continue;
      v.L.forEach((q, i) => {
        if (q.sys ? q.sys !== "act" : q.c !== ST.on) return;
        v.leds.setColorAt(i, col.setHex(q.c).multiplyScalar(Math.random() < 0.22 ? 0.35 : 1));
      });
      v.leds.instanceColor.needsUpdate = true;
    }
  }
  // from far off the small parts are less than a pixel: leave them out
  function lod() {
    for (const n in devs) {
      const d = devs[n];
      if (!d._dev || !d.pos) continue;
      const near = camera.position.distanceTo(d.pos) < 125;
      if (near === d._dev.near) continue;
      d._dev.near = near;
      if (d._dev.leds) d._dev.leds.visible = near;
      if (d.kind !== "ext") d._dev.parts.visible = near;
    }
    for (const k in sites) {
      const s = sites[k];
      if (s.epLines) s.epLines.visible = s.epOn !== false && camera.position.distanceTo(s.center) < 125;
    }
  }

  /* ---------------------------------------------------------------- racks and cables */
  const steel = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.35, roughness: 0.4 });
  // an open four-post rack around one column of devices; y is the height of each device
  function rack(x, z, top, shelves, width) {
    const P = new Parts(),
      w = width / 2 + 0.17,
      f = 1.17,
      b = -1.3,
      post = 0xb9cad7,
      hole = 0x4a5c6a;
    steel.envMap = env();
    steel.envMapIntensity = 0.6;
    for (const sx of [-1, 1])
      for (const pz of [f, b]) {
        P.box(sx * w, top / 2 + 0.1, pz, 0.15, top, 0.13, post);
        if (pz === f) for (let y = 0.4; y < top; y += 0.17) P.plate(sx * w, y, pz + 0.067, 0.045, 0.06, hole);
      }
    for (const y of [0.2, top + 0.06]) {
      for (const pz of [f, b]) P.box(0, y, pz, w * 2 + 0.15, 0.14, 0.13, post);
      for (const sx of [-1, 1]) P.box(sx * w, y, (f + b) / 2, 0.15, 0.14, f - b, post);
    }
    for (const s of shelves) P.box(0, s, -0.1, w * 2 - 0.14, 0.05, 2.35, 0xb7c6d2);
    const m = new THREE.Mesh(P.build(), steel);
    m.position.set(x, 0, z);
    m.castShadow = m.receiveShadow = true;
    return m;
  }
  // raised-floor tiles on the platform of a site
  let tiles = null;
  function floor(w, d) {
    if (!tiles) {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 128;
      const c = cv.getContext("2d");
      c.fillStyle = "#c9d1d8";
      c.fillRect(0, 0, 128, 128);
      c.strokeStyle = "#a9b9c5";
      c.lineWidth = 3;
      c.strokeRect(0, 0, 128, 128);
      const t = new THREE.CanvasTexture(cv);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      tiles = new THREE.MeshStandardMaterial({ map: t, roughness: 0.85, metalness: 0 });
    }
    const g = new THREE.PlaneGeometry(w - 0.3, d - 0.3),
      uv = g.attributes.uv,
      T = 1.5;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, ((uv.getX(i) - 0.5) * (w - 0.3)) / T, ((uv.getY(i) - 0.5) * (d - 0.3)) / T);
    const m = new THREE.Mesh(g, tiles);
    m.rotation.x = -Math.PI / 2;
    m.position.y = 0.105;
    m.receiveShadow = true;
    return m;
  }

  // the board the host cables are spread on, under the racks
  function board(b) {
    const P = new Parts(),
      w = b.x1 - b.x0,
      h = b.y1 - b.y0,
      x = (b.x0 + b.x1) / 2,
      y = (b.y0 + b.y1) / 2;
    P.box(x, y, b.z - 0.03, w, h, 0.04, 0xf4f8fb);
    for (const s of [-1, 1]) {
      P.box(x, y + (s * h) / 2, b.z - 0.02, w + 0.1, 0.05, 0.09, 0xb9cad7);
      P.box(x + (s * w) / 2, y / 2 + b.y1 / 2 - h / 4, b.z - 0.02, 0.06, b.y1 - 0.1, 0.09, 0xb9cad7);
    }
    const m = new THREE.Mesh(P.build(), steel);
    m.receiveShadow = false;
    m.castShadow = true;
    return m;
  }
  /* a round cable through a list of points. Many cables can go in one mesh: into is where to add. */
  function pipe(pts, r, sides, hex, into) {
    const o = into || { pos: [], nor: [], col: [], idx: [] },
      c = new THREE.Color(hex),
      T = new THREE.Vector3(),
      N = new THREE.Vector3(),
      B = new THREE.Vector3(),
      last = new THREE.Vector3();
    const from = o.pos.length / 3;
    pts.forEach((p, i) => {
      T.copy(pts[Math.min(i + 1, pts.length - 1)]).sub(pts[Math.max(i - 1, 0)]).normalize();
      if (!i) N.set(Math.abs(T.x) < 0.8 ? 1 : 0, Math.abs(T.x) < 0.8 ? 0 : 1, 0);
      else N.copy(last);
      N.addScaledVector(T, -N.dot(T)).normalize();
      last.copy(N);
      B.crossVectors(T, N);
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2,
          x = Math.cos(a),
          y = Math.sin(a),
          nx = N.x * x + B.x * y,
          ny = N.y * x + B.y * y,
          nz = N.z * x + B.z * y;
        o.pos.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
        o.nor.push(nx, ny, nz);
        o.col.push(c.r, c.g, c.b);
        if (i) {
          const q = from + i * sides + k,
            w = from + i * sides + ((k + 1) % sides);
          o.idx.push(q - sides, w - sides, q, w - sides, w, q);
        }
      }
    });
    return into ? [from, o.pos.length / 3] : tube(o);
  }
  function tube(o) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(o.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(o.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(o.col, 3));
    g.setIndex(o.idx);
    return g;
  }
  /* corners of a cable run, rounded, as a curve with a steady speed along it */
  function bend(pts, r) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i],
        u = p.clone().sub(pts[i - 1]),
        w = pts[i + 1].clone().sub(p),
        q = Math.min(r, u.length() * 0.48, w.length() * 0.48);
      if (q < 0.01) continue;
      const c = new THREE.QuadraticBezierCurve3(p.clone().addScaledVector(u.normalize(), -q), p, p.clone().addScaledVector(w.normalize(), q));
      for (const k of [0, 0.25, 0.5, 0.75, 1]) out.push(c.getPoint(k));
    }
    out.push(pts[pts.length - 1]);
    return out;
  }
  const along = (pts) => new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0);
  /* a patch cord, dressed the way a rack is: out of the socket, down to the gap under the device,
     along it to the side of the rack, up or down the side, and in to the other socket the same way */
  function cord(L, i) {
    const a = portAt(L.a, L.pa),
      b = portAt(L.b, L.pb),
      V = (x, y, z) => new THREE.Vector3(x, y, z);
    const A = a.clone().add(L.a.pos),
      B = b.clone().add(L.b.pos);
    const same = Math.abs(L.a.pos.x - L.b.pos.x) < 1,
      k = i % 7;
    // the side lane: next to the rack for one rack, the space between two racks for a pair
    const lane = same
      ? L.a.pos.x + (a.x + b.x < 1 ? -1 : 1) * (rackWidth(L.a.site) / 2 + 0.35 + (i % 5) * 0.045)
      : (L.a.pos.x + L.b.pos.x) / 2 + (k - 3) * 0.05;
    // a backup position runs below and in front of the cables that are there
    const low = L.backup ? 0.24 : 0,
      out = L.backup ? 0.24 : 0;
    const leg = (d, p, P) => {
      if (p.z < 0) {
        const z = P.z - 0.18 - k * 0.03;
        return [P, V(P.x, P.y, z), V(lane, P.y, z)];
      }
      const z = P.z + 0.13 + out + (i % 4) * 0.045,
        y = d.pos.y - d.dim.H / 2 - 0.12 - low - k * 0.05;
      return [P, V(P.x, P.y, z), V(P.x, y, z), V(lane, y, z)];
    };
    return along(bend([...leg(L.a, a, A), ...leg(L.b, b, B).reverse()], 0.16));
  }

  /* the way of a cable that is not there: short pieces with gaps, never to be taken for a cable */
  const bit = new THREE.CylinderGeometry(1, 1, 1, 8);
  function dashes(curve, r, hex, step) {
    const n = Math.max(2, Math.floor(curve.getLength() / (step || 0.42))),
      m = new THREE.InstancedMesh(bit, new THREE.MeshBasicMaterial({ color: hex }), n),
      o = new THREE.Object3D(),
      up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < n; i++) {
      const a = curve.getPointAt((i + 0.18) / n),
        b = curve.getPointAt((i + 0.76) / n);
      o.position.copy(a).lerp(b, 0.5);
      o.scale.set(r, a.distanceTo(b), r);
      o.quaternion.setFromUnitVectors(up, b.sub(a).normalize());
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
    m.frustumCulled = false; // its box is that of one piece
    return m;
  }

  return { build, rackWidth, frame, layers, floor, board, pipe, tube, paint, plug, look, blink, lod, portAt, portOf, portUnder, mouth, rack, cord, bend, along, dashes, Parts };
})();

/* ------------------------------------------------------------------ hosts */
/* Small models for what is plugged into the switches. White parts take the colour of the host's role. */
const HOSTGEO = (() => {
  const W = 0xffffff,
    K = 0x1f2a33,
    G = 0xb4c0ca,
    Y = -0.25; // the floor of the model
  const cache = {};
  const make = {
    server(P) {
      P.box(0, Y + 0.42, 0, 0.44, 0.84, 0.74, W);
      P.plate(0, Y + 0.42, 0.372, 0.36, 0.74, K);
      for (let i = 0; i < 4; i++) P.plate(0, Y + 0.7 - i * 0.12, 0.374, 0.28, 0.07, 0x54636f);
      P.plate(-0.1, Y + 0.14, 0.374, 0.05, 0.05, 0x4fe08d);
    },
    pc(P) {
      P.box(0, Y + 0.03, 0.02, 0.36, 0.05, 0.26, G);
      P.box(0, Y + 0.18, -0.03, 0.07, 0.3, 0.05, G);
      P.box(0, Y + 0.58, 0, 0.86, 0.54, 0.06, W);
      P.plate(0, Y + 0.6, 0.032, 0.78, 0.44, K);
      P.plate(-0.12, Y + 0.64, 0.034, 0.42, 0.24, 0x3f86b8);
    },
    camera(P) {
      P.drum(0, Y, -0.12, 0.17, 0.05, G);
      P.box(0, Y + 0.3, -0.12, 0.07, 0.55, 0.07, G);
      P.box(0, Y + 0.64, 0.06, 0.3, 0.26, 0.62, W);
      P.box(0, Y + 0.79, 0.12, 0.36, 0.03, 0.72, G);
      P.ring(0, Y + 0.64, 0.372, 0, 0.1, K, 16).ring(0, Y + 0.64, 0.374, 0, 0.045, 0x4a9ad0, 12);
    },
    printer(P) {
      P.box(0, Y + 0.25, 0, 0.78, 0.44, 0.6, W);
      P.box(0, Y + 0.5, -0.04, 0.7, 0.07, 0.46, K);
      P.plate(0, Y + 0.2, 0.302, 0.56, 0.06, K);
      P.box(0, Y + 0.15, 0.38, 0.5, 0.02, 0.18, 0xf6f8fa);
    },
    clock(P) {
      P.box(0, Y + 0.05, 0, 0.3, 0.1, 0.24, G);
      P.box(0, Y + 0.2, 0, 0.06, 0.24, 0.06, G);
      P.box(0, Y + 0.52, 0, 0.92, 0.4, 0.12, W);
      P.plate(0, Y + 0.52, 0.062, 0.82, 0.3, K);
      for (const x of [-0.27, -0.12, 0.12, 0.27]) P.plate(x, Y + 0.52, 0.064, 0.09, 0.18, 0xff5a4e);
      for (const y of [0.47, 0.57]) P.plate(0, Y + y, 0.064, 0.025, 0.025, 0xff5a4e);
    },
    radar(P) {
      P.drum(0, Y, 0, 0.26, 0.4, W, 18, 0.2);
      P.drum(0, Y + 0.4, 0, 0.09, 0.16, G);
      P.box(0, Y + 0.64, 0, 1.0, 0.15, 0.15, W);
      P.plate(0, Y + 0.64, 0.077, 0.92, 0.07, K);
    },
    power(P) {
      P.box(0, Y + 0.36, 0, 0.5, 0.72, 0.6, W);
      P.plate(0, Y + 0.54, 0.302, 0.34, 0.16, K);
      for (let i = 0; i < 4; i++) P.plate(-0.105 + i * 0.07, Y + 0.54, 0.304, 0.045, 0.09, 0x4fe08d);
      for (let i = 0; i < 4; i++) P.plate(0, Y + 0.12 + i * 0.07, 0.302, 0.34, 0.025, K);
    },
    storage(P) {
      P.box(0, Y + 0.27, 0, 0.88, 0.52, 0.66, W);
      for (let r = 0; r < 2; r++) for (let i = 0; i < 6; i++) P.plate(-0.335 + i * 0.134, Y + 0.15 + r * 0.23, 0.332, 0.11, 0.19, K).plate(-0.335 + i * 0.134, Y + 0.08 + r * 0.23, 0.334, 0.03, 0.02, 0x4fe08d);
    },
    cloud(P) {
      P.box(0, Y + 0.16, 0, 0.86, 0.26, 0.5, W);
      P.plate(0, Y + 0.16, 0.252, 0.76, 0.18, K);
      for (let i = 0; i < 6; i++) P.plate(-0.3 + i * 0.12, Y + 0.14, 0.254, 0.08, 0.08, 0x7b8b98);
    },
  };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0.08 });
  return {
    mat,
    kind: (e) => SIMICON.hostKind(e.name, e.role),
    geo(k) {
      if (cache[k]) return cache[k];
      const P = new Parts();
      (make[k] || make.server)(P);
      return (cache[k] = P.build());
    },
  };
})();
