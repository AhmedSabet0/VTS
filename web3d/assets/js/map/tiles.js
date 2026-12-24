/* Map ground: satellite or built-in map tiles on a quadtree, with real relief when the server has it.
   World units are kilometres, x east and z south of the origin in data/canal.js. */
"use strict";

const GEO = (() => {
  const O = window.CANAL.origin;
  const mercY = (lat) => {
    const r = (lat * Math.PI) / 180;
    return (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2;
  };
  const latOf = (my) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
  return {
    O,
    mercY,
    latOf,
    xOf: (lon) => (lon - O.lon) * O.kx,
    zOf: (lat) => -(lat - O.lat) * O.kz,
    lonAt: (x) => O.lon + x / O.kx,
    latAt: (z) => O.lat - z / O.kz,
    v3: (lat, lon, y) => new THREE.Vector3((lon - O.lon) * O.kx, y || 0, -(lat - O.lat) * O.kz),
  };
})();

/* ------------------------------------------------------------------ relief */
const RELIEF = (() => {
  const EXAG = 2.4; // vertical exaggeration, shown in the map credits
  const Z = 9;
  let grid = null; // Float32Array of metres, web-mercator pixels at zoom Z
  let gx0 = 0,
    gy0 = 0,
    W = 0,
    H = 0;
  const box = { x0: 0, z0: 0, x1: 1, z1: 1 };
  let tex = null;
  const sample = (px, py) => {
    // bilinear in metres
    if (px < 0 || py < 0 || px >= W - 1 || py >= H - 1) return 0;
    const x = px | 0,
      y = py | 0,
      fx = px - x,
      fy = py - y,
      i = y * W + x;
    return (
      (grid[i] * (1 - fx) + grid[i + 1] * fx) * (1 - fy) +
      (grid[i + W] * (1 - fx) + grid[i + W + 1] * fx) * fy
    );
  };
  // low ground stays flat, so the canal, the lakes and what is drawn on them never sink into it
  const lift = (m) => {
    if (m <= 6) return 0;
    const t = Math.min(1, (m - 6) / 90);
    return (m / 1000) * EXAG * t * t * (3 - 2 * t);
  };
  function heightAt(x, z) {
    if (!grid) return 0;
    const n = 256 * 2 ** Z;
    const px = ((GEO.lonAt(x) + 180) / 360) * n - gx0,
      py = GEO.mercY(GEO.latAt(z)) * n - gy0;
    // fade to flat at the edge of the data
    const e = Math.min(px, py, W - 1 - px, H - 1 - py);
    if (e <= 0) return 0;
    return lift(sample(px, py)) * Math.min(1, e / 90);
  }
  function decode(img, into, ox, oy) {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 256;
    const c = cv.getContext("2d", { willReadFrequently: true });
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, 256, 256).data;
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        const i = (y * 256 + x) * 4;
        into[(oy + y) * W + ox + x] = d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;
      }
  }
  async function load(info) {
    if (!info.dem || !info.dem.available) return false;
    const [lo0, la0, lo1, la1] = info.canal,
      n = 2 ** Z;
    const tx0 = Math.floor(((lo0 + 180) / 360) * n),
      tx1 = Math.floor(((lo1 + 180) / 360) * n),
      ty0 = Math.floor(GEO.mercY(la1) * n),
      ty1 = Math.floor(GEO.mercY(la0) * n);
    W = (tx1 - tx0 + 1) * 256;
    H = (ty1 - ty0 + 1) * 256;
    const g = new Float32Array(W * H);
    let ok = 0,
      all = 0;
    await Promise.all(
      Array.from({ length: (tx1 - tx0 + 1) * (ty1 - ty0 + 1) }, async (_, k) => {
        const tx = tx0 + (k % (tx1 - tx0 + 1)),
          ty = ty0 + Math.floor(k / (tx1 - tx0 + 1));
        all++;
        try {
          const im = new Image();
          im.src = `/api/map/tiles/dem/${Z}/${tx}/${ty}`;
          await im.decode();
          decode(im, g, (tx - tx0) * 256, (ty - ty0) * 256);
          ok++;
        } catch (e) {
          /* a missing tile stays flat */
        }
      }),
    );
    if (ok < all * 0.6) return false;
    grid = g;
    gx0 = tx0 * 256;
    gy0 = ty0 * 256;
    box.x0 = GEO.xOf((tx0 / n) * 360 - 180);
    box.x1 = GEO.xOf(((tx1 + 1) / n) * 360 - 180);
    box.z0 = GEO.zOf(GEO.latOf(ty0 / n));
    box.z1 = GEO.zOf(GEO.latOf((ty1 + 1) / n));
    // slopes for the shader, one texel per height sample
    const d = new Uint8Array(W * H * 4),
      kmpp = ((box.x1 - box.x0) / W) * 2;
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        const e = Math.min(1, Math.min(x, y, W - 1 - x, H - 1 - y) / 90);
        const sx = ((grid[i + 1] - grid[i - 1]) / 1000 / kmpp) * EXAG * e,
          sz = ((grid[i + W] - grid[i - W]) / 1000 / kmpp) * EXAG * e;
        d[i * 4] = Math.max(0, Math.min(255, 128 + sx * 127));
        d[i * 4 + 1] = Math.max(0, Math.min(255, 128 + sz * 127));
        d[i * 4 + 3] = 255;
      }
    for (let x = 0; x < W; x++) for (const y of [0, H - 1]) d.set([128, 128, 0, 255], (y * W + x) * 4);
    for (let y = 0; y < H; y++) for (const x of [0, W - 1]) d.set([128, 128, 0, 255], (y * W + x) * 4);
    tex = new THREE.DataTexture(d, W, H, THREE.RGBAFormat);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return true;
  }
  return {
    load,
    heightAt,
    EXAG,
    box,
    get texture() {
      return tex;
    },
    get ready() {
      return !!grid;
    },
  };
})();

/* ------------------------------------------------------------------ ground */
class Ground {
  constructor(scene, info) {
    this.info = info;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.layer = "base";
    this.queue = [];
    this.active = 0;
    this.live = 0;
    this.stamp = 0;
    this.onload = null;
    const white = new THREE.DataTexture(new Uint8Array([128, 128, 0, 255]), 1, 1, THREE.RGBAFormat);
    white.needsUpdate = true;
    this.uni = {
      uStyle: { value: 0 }, // 0 satellite, 1 built-in map
      uDark: { value: 0 },
      uLight: { value: 0 },
      uHaze: { value: new THREE.Color(0xc4d3dd) },
      uTime: { value: 0 },
      uRelief: { value: white },
      uBox: { value: new THREE.Vector4(0, 0, 1, 1) },
      uHasRelief: { value: 0 },
      uDetail: { value: 0 },
    };
    this.ray = new THREE.Raycaster();
    this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.frustum = new THREE.Frustum();
    this.mat4 = new THREE.Matrix4();
    this.setLayer("base");
  }

  limits() {
    const I = this.info;
    return this.layer === "sat"
      ? { root: 6, wide: I.sat.wide, max: I.sat.max }
      : { root: 6, wide: 9, max: I.base.max || 12 };
  }

  setLayer(name) {
    if (this.roots) for (const r of this.roots) this.drop(r, true);
    this.layer = name;
    this.queue.length = 0;
    this.uni.uStyle.value = name === "sat" ? 0 : 1;
    this.roots = [];
    const z = this.limits().root,
      n = 2 ** z,
      [lo0, la0, lo1, la1] = this.info.region;
    for (let x = Math.floor(((lo0 + 180) / 360) * n); x <= Math.floor(((lo1 + 180) / 360) * n); x++)
      for (let y = Math.floor(GEO.mercY(la1) * n); y <= Math.floor(GEO.mercY(la0) * n); y++)
        this.roots.push(this.node(z, x, y));
  }

  node(z, x, y) {
    const n = 2 ** z;
    const x0 = GEO.xOf((x / n) * 360 - 180),
      x1 = GEO.xOf(((x + 1) / n) * 360 - 180),
      z0 = GEO.zOf(GEO.latOf(y / n)),
      z1 = GEO.zOf(GEO.latOf((y + 1) / n));
    const c = new THREE.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2);
    return {
      z,
      x,
      y,
      x0,
      x1,
      z0,
      z1,
      c,
      size: x1 - x0,
      sphere: new THREE.Sphere(c, Math.hypot(x1 - x0, z1 - z0) / 2 + 2.5),
      state: "new", // new, wait, ready, none
      mesh: null,
      kids: null,
      used: 0,
      retry: 0,
    };
  }

  // may this tile exist at all, given what the layer holds
  exists(z, x, y) {
    const L = this.limits();
    if (z > L.max) return false;
    if (z <= L.wide) return true;
    const [lo0, la0, lo1, la1] = this.layer === "sat" ? this.info.canal : [31.78, 29.62, 32.98, 31.56],
      n = 2 ** z;
    return (
      x >= Math.floor(((lo0 + 180) / 360) * n) &&
      x <= Math.floor(((lo1 + 180) / 360) * n) &&
      y >= Math.floor(GEO.mercY(la1) * n) &&
      y <= Math.floor(GEO.mercY(la0) * n)
    );
  }

  build(t, img) {
    const tex = new THREE.Texture(img);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = Ground.aniso;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    const relief = RELIEF.ready && t.size > 3;
    const N = relief ? (t.z >= 7 && t.z <= 11 ? 32 : 12) : 6;
    const pos = [],
      uv = [],
      idx = [],
      n = 2 ** t.z;
    const skirt = Math.min(1.5, t.size * 0.03);
    // a grid with a skirt all round: neighbours at another zoom leave no crack
    for (let j = -1; j <= N + 1; j++)
      for (let i = -1; i <= N + 1; i++) {
        const u = Math.min(1, Math.max(0, i / N)),
          v = Math.min(1, Math.max(0, j / N));
        const x = t.x0 + (t.x1 - t.x0) * u,
          z = GEO.zOf(GEO.latOf((t.y + v) / n));
        const edge = i < 0 || j < 0 || i > N || j > N;
        pos.push(x, (relief ? RELIEF.heightAt(x, z) : 0) - (edge ? skirt : 0), z);
        uv.push(u, 1 - v);
      }
    const M = N + 3;
    for (let j = 0; j < M - 1; j++)
      for (let i = 0; i < M - 1; i++) {
        const a = j * M + i;
        idx.push(a, a + M, a + 1, a + 1, a + M, a + M + 1);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    const nor = new Float32Array(pos.length);
    for (let i = 1; i < nor.length; i += 3) nor[i] = 1;
    g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, this.material(tex));
    m.receiveShadow = true;
    m.visible = false;
    m.renderOrder = -10;
    m.frustumCulled = false; // culled by the quadtree
    t.mesh = m;
    t.state = "ready";
    this.group.add(m);
    this.live++;
  }

  material(map) {
    const m = new THREE.MeshLambertMaterial({ map });
    const U = this.uni;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vW;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvW = (modelMatrix * vec4(position, 1.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
varying vec3 vW;
uniform float uStyle, uDark, uLight, uTime, uHasRelief, uDetail;
uniform vec3 uHaze;
uniform sampler2D uRelief;
uniform vec4 uBox;
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }`,
        )
        .replace(
          "#include <map_fragment>",
          `
vec3 c = texture2D(map, vUv).rgb;
// the 2016 mosaic is over-bright and yellow over sand: roll the highlights off, give the desert
// its own hue back at the same lightness, and warm the white spoil banks beside the canal
if (uStyle < 0.5) {
  vec3 raw = c;
  float l = dot(c, vec3(0.30, 0.59, 0.11));
  float k = pow(max(l, 0.001), 0.28) * (1.0 - 0.24 * smoothstep(0.55, 1.0, l));
  c *= k;
  float l2 = l * k;
  float y = smoothstep(0.12, 0.42, (raw.r + raw.g) * 0.5 - raw.b);
  c = mix(c, vec3(1.16, 0.985, 0.745) * l2, 0.8 * y);
  float white = smoothstep(0.72, 0.98, raw.b) * (1.0 - y);
  c = mix(c, vec3(0.90, 0.85, 0.755) * (0.86 + 0.14 * l), 0.85 * white);
  float m = dot(c, vec3(0.30, 0.59, 0.11));
  c = mix(vec3(m), c, 1.08);
}
float water = smoothstep(0.015, 0.09, c.b - c.r) * (1.0 - smoothstep(0.50, 0.68, c.r));
// fine texture up close, where the photo runs out of pixels
if (uDetail > 0.01) {
  float n = vn(vW.xz * 9.0) * 0.5 + vn(vW.xz * 31.0) * 0.32 + vn(vW.xz * 97.0) * 0.18;
  c *= 1.0 + (n - 0.5) * 0.22 * uDetail * (1.0 - water);
  float w1 = vn(vW.xz * 26.0 + vec2(uTime * 0.55, uTime * 0.31)), w2 = vn(vW.xz * 41.0 - vec2(uTime * 0.42, -uTime * 0.38));
  c += water * uDetail * (pow(w1 * w2, 1.6) * 0.13 - 0.018);
}
if (uHasRelief > 0.5) {
  vec2 q = (vW.xz - uBox.xy) / (uBox.zw - uBox.xy);
  if (q.x > 0.0 && q.y > 0.0 && q.x < 1.0 && q.y < 1.0) {
    vec2 s = (texture2D(uRelief, q).rg * 255.0 - 128.0) / 127.0;
    vec3 nn = normalize(vec3(-s.x * 1.6, 1.0, -s.y * 1.6));
    float sh = dot(nn, normalize(vec3(-0.55, 0.62, -0.55))) / 0.6235;
    c *= mix(1.0, clamp(sh, 0.42, 1.42), 0.85 * (1.0 - water));
  }
}
if (uDark > 0.0) {
  float l = dot(c, vec3(0.30, 0.59, 0.11));
  vec3 landD = mix(vec3(0.055, 0.085, 0.125), vec3(0.20, 0.255, 0.32), l);
  vec3 seaD = mix(vec3(0.020, 0.050, 0.095), vec3(0.075, 0.165, 0.245), l * 1.5);
  c = mix(c, mix(landD, seaD, water), uDark);
}
if (uLight > 0.0) {
  float l = dot(c, vec3(0.30, 0.59, 0.11));
  vec3 landL = mix(vec3(0.80, 0.875, 0.925), vec3(1.0), smoothstep(0.12, 0.62, l));
  vec3 seaL = mix(vec3(0.520, 0.725, 0.860), vec3(0.655, 0.820, 0.920), smoothstep(0.05, 0.45, l));
  c = mix(c, mix(landL, seaL, water), uLight);
}
diffuseColor.rgb = c;`,
        )
        .replace(
          "#include <fog_fragment>",
          `
float far = smoothstep(300.0, 455.0, length(vW.xz));
float air = 1.0 - exp(-pow(length(vW - cameraPosition) / 760.0, 2.6));
gl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, max(far, air));`,
        );
    };
    m.customProgramCacheKey = () => "ground3";
    return m;
  }

  request(t, prio) {
    if (t.state === "none" && performance.now() > t.retry) t.state = "new";
    if (t.state !== "new") return;
    t.state = "wait";
    t.prio = prio;
    this.queue.push(t);
  }

  pump() {
    if (!this.queue.length || this.active >= 8) return;
    // what is still wanted, coarse tiles first, then the ones near the middle of the view
    this.queue = this.queue.filter((t) => {
      if (this.stamp - t.used < 30) return true;
      t.state = "new";
      return false;
    });
    this.queue.sort((a, b) => a.z - b.z || a.prio - b.prio);
    while (this.active < 8 && this.queue.length) {
      const t = this.queue.shift(),
        layer = this.layer;
      this.active++;
      const im = new Image();
      im.decoding = "async";
      im.src = `/api/map/tiles/${layer}/${t.z}/${t.x}/${t.y}`;
      im.decode()
        .then(() => {
          if (this.layer === layer && t.state === "wait") this.build(t, im);
          if (this.onload) this.onload();
        })
        .catch(() => {
          // not there, or a hiccup: ask again later, less and less often
          t.state = "none";
          t.fails = (t.fails || 0) + 1;
          t.retry = performance.now() + Math.min(300000, 6000 * 3 ** t.fails);
        })
        .finally(() => this.active--);
    }
  }

  drop(t, all) {
    if (t.kids) for (const k of t.kids) this.drop(k, true);
    t.kids = null;
    if (!all) return;
    if (t.mesh) {
      this.group.remove(t.mesh);
      t.mesh.geometry.dispose();
      t.mesh.material.map.dispose();
      t.mesh.material.dispose();
      t.mesh = null;
      this.live--;
    }
    if (t.state !== "wait") t.state = "new";
  }

  rebuild() {
    // the relief arrived after the first tiles: build them again on it
    this.uni.uRelief.value = RELIEF.texture;
    this.uni.uBox.value.set(RELIEF.box.x0, RELIEF.box.z0, RELIEF.box.x1, RELIEF.box.z1);
    this.uni.uHasRelief.value = 1;
    const walk = (t) => {
      if (t.mesh) {
        const img = t.mesh.material.map.image,
          vis = t.mesh.visible;
        this.group.remove(t.mesh);
        t.mesh.geometry.dispose();
        t.mesh.material.map.dispose();
        t.mesh.material.dispose();
        this.live--;
        this.build(t, img);
        t.mesh.visible = vis;
      }
      if (t.kids) t.kids.forEach(walk);
    };
    this.roots.forEach(walk);
  }

  update(camera, dt) {
    this.stamp++;
    this.uni.uTime.value += dt;
    this.mat4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.mat4);
    const ppu = innerHeight / 2 / Math.tan((camera.fov * Math.PI) / 360),
      sharp = 1.45 / Math.min(1.6, devicePixelRatio || 1),
      cam = camera.position;
    const dist = (t) => {
      const dx = Math.max(t.x0 - cam.x, 0, cam.x - t.x1),
        dz = Math.max(t.z0 - cam.z, 0, cam.z - t.z1);
      return Math.max(0.4, Math.hypot(dx, dz, cam.y));
    };
    const hide = (t) => {
      if (t.mesh) t.mesh.visible = false;
      if (t.kids) t.kids.forEach(hide);
    };
    // draws the tile or its children; false when there is nothing to draw yet
    const visit = (t) => {
      t.used = this.stamp;
      if (!this.frustum.intersectsSphere(t.sphere)) {
        hide(t);
        return true;
      }
      const d = dist(t),
        px = ((t.size / 256) * ppu) / d;
      let split = px > sharp;
      if (split && !this.exists(t.z + 1, t.x * 2, t.y * 2) && !this.exists(t.z + 1, t.x * 2 + 1, t.y * 2 + 1)) split = false;
      if (split) {
        if (!t.kids)
          t.kids = [0, 1, 2, 3].map((k) => this.node(t.z + 1, t.x * 2 + (k & 1), t.y * 2 + (k >> 1)));
        let ready = true;
        for (const k of t.kids) {
          if (!this.exists(k.z, k.x, k.y)) k.state = "none", (k.retry = Infinity);
          k.used = this.stamp;
          if (k.state !== "ready") {
            this.request(k, dist(k));
            ready = false;
          }
        }
        if (ready) {
          if (t.mesh) t.mesh.visible = false;
          t.kids.forEach(visit);
          return true;
        }
      }
      if (t.state !== "ready") this.request(t, d);
      if (t.kids) t.kids.forEach((k) => (split && k.state === "ready" ? hide(k) : hide(k)));
      if (t.mesh) t.mesh.visible = true;
      return !!t.mesh;
    };
    this.roots.forEach(visit);
    this.pump();
    // forget branches nobody has looked at for a while
    if (this.live > 260 && this.stamp % 40 === 0) {
      const sweep = (t) => {
        if (!t.kids) return;
        if (t.kids.every((k) => this.stamp - k.used > 240)) this.drop(t, false);
        else t.kids.forEach(sweep);
      };
      this.roots.forEach(sweep);
    }
  }

  get settled() {
    return !this.queue.length && !this.active;
  }

  // the ground point under a screen position, for the cursor read-out, zoom and placing sites
  at(ndc, camera) {
    this.ray.setFromCamera(ndc, camera);
    const p = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(this.plane, p)) return null;
    if (RELIEF.ready)
      for (let i = 0; i < 4; i++) {
        const y = RELIEF.heightAt(p.x, p.z);
        this.plane.constant = -y;
        const q = this.ray.ray.intersectPlane(this.plane, new THREE.Vector3());
        this.plane.constant = 0;
        if (!q) break;
        p.copy(q);
      }
    return p;
  }
}
Ground.aniso = 1;
