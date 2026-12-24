/* What is drawn over the map ground: link ribbons, the canal line and ships */
"use strict";

/* A line with a width in pixels that stays crisp at any zoom, with an optional moving pulse. */
class Ribbon {
  constructor(points, o) {
    const n = points.length,
      pos = [],
      prev = [],
      next = [],
      side = [],
      run = [],
      idx = [];
    let L = 0;
    for (let i = 0; i < n; i++) {
      const p = points[i],
        a = points[Math.max(0, i - 1)],
        b = points[Math.min(n - 1, i + 1)];
      if (i) L += p.distanceTo(points[i - 1]);
      for (const s of [-1, 1]) {
        pos.push(p.x, p.y, p.z);
        prev.push(a.x, a.y, a.z);
        next.push(b.x, b.y, b.z);
        side.push(s);
        run.push(L);
      }
      if (i) {
        const k = i * 2;
        idx.push(k - 2, k - 1, k, k, k - 1, k + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("prev", new THREE.Float32BufferAttribute(prev, 3));
    g.setAttribute("next", new THREE.Float32BufferAttribute(next, 3));
    g.setAttribute("side", new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute("run", new THREE.Float32BufferAttribute(run, 1));
    g.setIndex(idx);
    this.length = L;
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(o.color) },
        uOpacity: { value: o.opacity == null ? 1 : o.opacity },
        uWidth: { value: o.width || 2 },
        uCase: { value: o.casing || 0 },
        uTime: Ribbon.time,
        uRes: Ribbon.res,
        uFlow: { value: o.flow || 0 },
        uLen: { value: L },
      },
      vertexShader: `
attribute vec3 prev, next; attribute float side, run;
uniform vec2 uRes; uniform float uWidth, uCase;
varying float vS, vR;
void main(){
  vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 a = projectionMatrix * modelViewMatrix * vec4(prev, 1.0);
  vec4 b = projectionMatrix * modelViewMatrix * vec4(next, 1.0);
  vec2 A = a.xy / max(a.w, 0.001) * uRes, B = b.xy / max(b.w, 0.001) * uRes;
  vec2 d = B - A; float l = length(d); d = l > 0.0001 ? d / l : vec2(1.0, 0.0);
  vec2 nrm = vec2(-d.y, d.x);
  float w = uWidth + uCase * 2.0 + 1.5;
  c.xy += nrm * side * w / uRes * c.w;
  vS = side * w; vR = run;
  gl_Position = c;
}`,
      fragmentShader: `
uniform vec3 uColor; uniform float uOpacity, uWidth, uCase, uTime, uFlow, uLen;
varying float vS, vR;
void main(){
  float d = abs(vS);
  float core = 1.0 - smoothstep(uWidth - 0.75, uWidth + 0.75, d);
  float cs = uCase > 0.0 ? (1.0 - smoothstep(uWidth + uCase - 0.75, uWidth + uCase + 0.75, d)) * 0.45 : 0.0;
  vec3 col = uColor; float a = core;
  if (uFlow != 0.0) {
    float per = max(uLen / 3.0, 9.0);
    float t = fract((vR - uTime * per * 0.22 * uFlow) / per);
    float pulse = smoothstep(0.80, 0.97, t) * (1.0 - smoothstep(0.985, 1.0, t));
    col = mix(col, vec3(1.0), pulse * 0.85);
    a = core * (0.72 + 0.28 * pulse);
  }
  float o = max(a, cs);
  gl_FragColor = vec4(mix(vec3(0.02, 0.05, 0.09), col, core), o * uOpacity);
  if (gl_FragColor.a < 0.004) discard;
}`,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = o.order || 2;
  }
  set opacity(v) {
    this.mat.uniforms.uOpacity.value = v;
    this.mesh.visible = v > 0.004;
  }
  set color(hex) {
    this.mat.uniforms.uColor.value.setHex(hex);
  }
  set width(v) {
    this.mat.uniforms.uWidth.value = v;
  }
  set flow(v) {
    this.mat.uniforms.uFlow.value = v;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
Ribbon.time = { value: 0 };
Ribbon.res = { value: new THREE.Vector2(1000, 1000) };

/* One container ship as a single coloured geometry, 0.4 km long at scale 1 */
const SHIP = (() => {
  const pos = [],
    col = [];
  const c = new THREE.Color();
  const tri = (a, b, d) => {
    for (const p of [a, b, d]) {
      pos.push(...p);
      col.push(c.r, c.g, c.b);
    }
  };
  const quad = (a, b, d, e) => {
    tri(a, b, d);
    tri(a, d, e);
  };
  const box = (x, y, z, w, h, d, hex) => {
    c.setHex(hex);
    const X0 = x - w / 2,
      X1 = x + w / 2,
      Y0 = y,
      Y1 = y + h,
      Z0 = z - d / 2,
      Z1 = z + d / 2;
    quad([X0, Y1, Z1], [X1, Y1, Z1], [X1, Y1, Z0], [X0, Y1, Z0]);
    quad([X0, Y0, Z1], [X1, Y0, Z1], [X1, Y1, Z1], [X0, Y1, Z1]);
    quad([X1, Y0, Z0], [X0, Y0, Z0], [X0, Y1, Z0], [X1, Y1, Z0]);
    quad([X1, Y0, Z1], [X1, Y0, Z0], [X1, Y1, Z0], [X1, Y1, Z1]);
    quad([X0, Y0, Z0], [X0, Y0, Z1], [X0, Y1, Z1], [X0, Y1, Z0]);
  };
  function build(hull, seed) {
    pos.length = col.length = 0;
    // hull: transom stern, parallel body, flared bow (bow at +z)
    const st = [
      [-0.2, 0.75],
      [-0.185, 0.95],
      [0.1, 1],
      [0.155, 0.72],
      [0.187, 0.3],
      [0.203, 0.02],
    ];
    const B = 0.031,
      D = 0.026;
    for (let i = 0; i < st.length - 1; i++) {
      const [z0, k0] = st[i],
        [z1, k1] = st[i + 1],
        f0 = 0.8,
        f1 = i > 2 ? 0.62 : 0.8;
      for (const s of [1, -1]) {
        for (const [y0, y1, hex] of [
          [0, 0.007, 0x7b2a22],
          [0.007, D, hull],
        ]) {
          c.setHex(hex);
          const w = (k, y, f) => B * k * (f + (1 - f) * (y / D));
          const a = [s * w(k0, y0, f0), y0, z0],
            b = [s * w(k1, y0, f1), y0, z1],
            e = [s * w(k1, y1, f1), y1, z1],
            g = [s * w(k0, y1, f0), y1, z0];
          s > 0 ? quad(b, a, g, e) : quad(a, b, e, g);
        }
      }
      c.setHex(0x59636b);
      quad([-B * k0, D, z0], [B * k0, D, z0], [B * k1, D, z1], [-B * k1, D, z1]);
    }
    c.setHex(hull);
    quad([-B * 0.6, 0, -0.2], [B * 0.6, 0, -0.2], [B * 0.75, D, -0.2], [-B * 0.75, D, -0.2]);
    // containers in bays, the bridge and the funnel
    const pal = [0xb5452f, 0x2f5f8f, 0xd9d6cd, 0x3f7a5a, 0xc98b2e, 0x8a8f96, 0x7a2f3a, 0x27466b];
    let r = seed;
    const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
    for (let z = -0.165; z < 0.15; z += 0.0245) {
      if (Math.abs(z - 0.062) < 0.013) continue;
      const wide = z > 0.12 ? 0.6 : 1;
      for (let i = 0; i < 4; i++) {
        const h = 0.012 + Math.floor(rnd() * 4) * 0.005;
        box((i - 1.5) * 0.0145 * wide, D, z, 0.0138 * wide, h, 0.0215, pal[Math.floor(rnd() * pal.length)]);
      }
    }
    box(0, D, 0.062, 0.056, 0.046, 0.011, 0xf1f2f0);
    box(0, D + 0.046, 0.062, 0.064, 0.006, 0.009, 0x2d3b48);
    box(0, D, -0.18, 0.02, 0.04, 0.012, 0x33475c);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos.slice(), 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col.slice(), 3));
    g.computeVertexNormals();
    return g;
  }
  const geos = [build(0x1f3a57, 7), build(0x24312f, 91), build(0x6b2a2a, 333)];
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const wake = (() => {
    const cv = document.createElement("canvas");
    cv.width = 64;
    cv.height = 256;
    const g = cv.getContext("2d");
    const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, "rgba(255,255,255,0.75)");
    gr.addColorStop(0.25, "rgba(255,255,255,0.28)");
    gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(24, 0);
    g.lineTo(40, 0);
    g.lineTo(60, 256);
    g.lineTo(4, 256);
    g.fill();
    return new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false });
  })();
  return (i) => {
    const G = new THREE.Group();
    const m = new THREE.Mesh(geos[i % geos.length], mat);
    m.castShadow = true;
    const w = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.62), wake);
    w.rotation.x = -Math.PI / 2;
    w.rotation.z = 0;
    w.position.set(0, 0.0015, -0.49);
    w.renderOrder = 1;
    G.add(w, m);
    return G;
  };
})();
