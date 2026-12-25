/* Render loop and start-up */
"use strict";

/* ---------------------------------------------------------------- loop */
let viewOffset = 0,
  viewDrop = 0; // how far the picture moves up, on a phone with the sheet open
function applyView() {
  const w = innerWidth,
    h = innerHeight;
  camera.aspect = w / h;
  if (Math.abs(viewOffset) > 0.5 || viewDrop > 0.5) camera.setViewOffset(w, h, viewOffset, viewDrop, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  applyView();
}
addEventListener("resize", resize);
resize();

// where the scene should be centred, given the panels that are open
function baseOffset() {
  if (innerWidth <= 860) return 0;
  const st = getComputedStyle(document.documentElement),
    px = (n) => parseFloat(st.getPropertyValue(n)) || 0;
  return ((panel.classList.contains("open") ? px("--panel-w") + 24 : 0) - px("--nav-w") - px("--rail-w") - 12) / 2;
}
// a phone shows the sheet over the lower part: centre the site in what is left above it
function targetDrop() {
  if (innerWidth > 860 || mode === "map" || !panel.classList.contains("open")) return 0;
  const top = panel.offsetTop;
  return top > 120 && top < innerHeight ? innerHeight / 2 - (top + 50) / 2 : 0;
}
function targetOffset() {
  return baseOffset() + towerAdj;
}
/* A site view is framed on the platform, and the device tower stands at the
   back of it: in a narrow window the tower lands well right of the middle of
   the band the rail and the detail sheet leave, so the labels of its right
   column have no lane and are pushed onto the models beside them. Slide the
   view until the tower sits in the middle of that band. */
let towerAdj = 0;
function bandCentre() {
  if (innerWidth <= 860) return innerWidth / 2; // the sheet is under the picture, not beside it
  const rail = $("#rail"),
    sheet = $("#panel");
  const left = rail ? rail.getBoundingClientRect().right : 0,
    right =
      sheet && sheet.classList.contains("open") ? sheet.getBoundingClientRect().left : innerWidth;
  return (left + right) / 2;
}

const v = new THREE.Vector3();
/* A handful of points off each model, enough to know where the model really is
   on screen: its bounding box is far taller than a router looks, and a label
   pushed away by it would end up nowhere near the device it names. */
function modelPoints(d) {
  if (d._pts) return d._pts;
  // the box the model stands in is as wide and as tall as the model, so its corners say enough
  const pts = [];
  for (let i = 0; i < d.mesh.geometry.attributes.position.count; i++) pts.push({ o: d.mesh, i });
  d._pts = pts;
  return pts;
}
/* A computer without a graphics card draws every frame on the processor. When the frames come too
   slowly, give up the shadows first and then the extra sharpness of a dense screen. */
const QUALITY = { auto: true, step: 0, sum: 0, n: 0 };
function watchSpeed(ms) {
  if (!QUALITY.auto || QUALITY.step > 1 || ms > 900) return;
  QUALITY.sum += ms;
  if (++QUALITY.n < 40) return;
  const slow = QUALITY.sum / QUALITY.n > 70;
  QUALITY.sum = QUALITY.n = 0;
  if (!slow) return;
  QUALITY.step++;
  if (QUALITY.step === 1) {
    sun.castShadow = false;
    shadeSite = () => {};
  } else {
    renderer.setPixelRatio(1);
    resize();
  }
}
let last = performance.now(),
  nearSite = null,
  labelsDirty = false;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  if (mode !== "map") watchSpeed(now - last);
  last = now;
  /* the packet simulator covers the chart: do not draw what nobody sees */
  if (typeof PKT !== "undefined" && PKT.isOpen()) {
    requestAnimationFrame(frame);
    return;
  }
  if (tween) {
    const k = Math.min(1, (now - tween.s) / tween.d),
      e = ease(k);
    camera.position.lerpVectors(tween.p0, tween.p1, e);
    controls.target.lerpVectors(tween.t0, tween.t1, e);
    if (k >= 1) tween = null;
  }
  const want = targetOffset();
  const drop = targetDrop();
  if (Math.abs(want - viewOffset) > 0.5 || Math.abs(drop - viewDrop) > 0.5) {
    const k = REDUCED ? 1 : Math.min(1, dt * 6);
    viewOffset += (want - viewOffset) * k;
    viewDrop += (drop - viewDrop) * k;
    applyView();
  }
  controls.update();
  if (mode === "map" && typeof MAP !== "undefined" && MAP) {
    MAP.tick(dt);
    renderer.render(MAP.scene, camera);
    requestAnimationFrame(frame);
    return;
  }
  if (!REDUCED && !CALM) {
    for (const c in flowTex) flowTex[c].offset.x -= dt * 0.55;
    for (const s of ships) {
      s.position.z += s.userData.dir * s.userData.v * dt;
      if (s.position.z > 110) s.position.z = -110;
      if (s.position.z < -110) s.position.z = 110;
    }
    if (ring.visible) ring.material.opacity = 0.55 + 0.4 * Math.sin(now / 260);
  }

  // device labels only for the site the camera is working on
  let best = null,
    bestDist = 1e9;
  if (camera.position.distanceTo(controls.target) < 95)
    for (const k in sites) {
      const d = sites[k].center.distanceTo(controls.target);
      if (d < bestDist) {
        bestDist = d;
        best = sites[k];
      }
    }
  if (bestDist > 40) best = null;
  if (best !== nearSite || labelsDirty) {
    if (nearSite) nearSite.devices.forEach((d) => (d.label.show = false));
    if (best) best.devices.forEach((d) => (d.label.show = d.mesh.visible));
    if (nearSite !== best) shadeSite(best);
    else renderer.shadowMap.needsUpdate = true;
    nearSite = best;
    labelsDirty = false;
  }
  DEVICE.lod();
  DEVICE.blink(nearSite, dt);
  if (flowRun) tickFlow(dt);
  if (window.PT) PT.tick(dt);

  // move the HTML labels to where their 3D point lands on screen
  const w = innerWidth,
    h = innerHeight;
  const taken = [];
  const hud = typeof MAP !== "undefined" && MAP && MAP.hudBoxes ? MAP.hudBoxes() : [];
  /* The models of the site on screen, as boxes: a label names a device, so it
     belongs next to that device and never on top of another one. The box is
     taken from the model's own points, not from its bounding box: a router's
     bounding box is much taller than the router looks, and a label would be
     pushed away from a device it is nowhere near. */
  const models = [];
  if (nearSite) {
    const q = new THREE.Vector3();
    for (const d of nearSite.devices) {
      if (!d.mesh || !d.mesh.visible) continue;
      const pts = modelPoints(d);
      if (!pts.length) continue;
      let x0 = 1e9,
        y0 = 1e9,
        x1 = -1e9,
        y1 = -1e9;
      for (const p of pts) {
        q.fromBufferAttribute(p.o.geometry.attributes.position, p.i)
          .applyMatrix4(p.o.matrixWorld)
          .project(camera);
        if (q.z >= 1) continue;
        const sx = ((q.x + 1) / 2) * w,
          sy = ((1 - q.y) / 2) * h;
        if (sx < x0) x0 = sx;
        if (sx > x1) x1 = sx;
        if (sy < y0) y0 = sy;
        if (sy > y1) y1 = sy;
      }
      if (x1 > x0 && y1 > y0) models.push({ dev: d, r: [x0, y0, x1, y1] });
    }
  }
  // the middle of the site on screen: a label goes on the side that faces away
  // from it, so the two columns of a stack never point their labels at each other
  let siteX = w / 2;
  if (models.length) {
    let lo = 1e9,
      hi = -1e9;
    for (const m of models) {
      lo = Math.min(lo, m.r[0]);
      hi = Math.max(hi, m.r[2]);
    }
    siteX = (lo + hi) / 2;
  }
  /* The tower's own place in the band, read off the projection: the projection
     shift cancels out of this, so it settles in a single frame and never fights
     the camera tween. Roomy windows keep the framing they always had. */
  if (models.length && innerWidth <= 1400 && document.body.classList.contains("is-site"))
    towerAdj = siteX + viewOffset - bandCentre() - baseOffset();
  else towerAdj = 0;
  const ownBox = (L) => {
    if (!L.dev) return null;
    for (const m of models) if (m.dev === L.dev) return m.r;
    return null;
  };
  const ox0 = (r, q) => Math.min(r[2], q[2]) > Math.max(r[0], q[0]),
    oy0 = (r, q) => Math.min(r[3], q[3]) > Math.max(r[1], q[1]);
  // how badly a box sits on something it must not cover; 0 means clear
  const cost = (r) => {
    let c = 0;
    const add = (q, gap) => {
      const ox = Math.min(r[2], q[2]) - Math.max(r[0], q[0]),
        oy = Math.min(r[3], q[3]) - Math.max(r[1], q[1]);
      if (ox > 0 && oy > 0) c += ox * oy + 1000;
      else if (ox > -gap && oy > -gap) c += 1; // touching: leave it a little air
    };
    for (const q of taken) add(q, 6);
    // the chrome is never covered: a label under the detail sheet or the bottom
    // bar is lost, while a label grazing a model can still be read
    for (const q of hud) if (ox0(r, q) && oy0(r, q)) c += 1e6;
    // its own model counts too: a pill pushed in from the edge of the view
    // must not end up sitting on the device it names
    for (const m of models) add(m.r, 4);
    return c;
  };
  /* Where a label can stand. Every device gets its label beside the model, on
     the side that faces away from the middle of the site, level with the device
     it names: the labels of a stack then line up in two clean columns either
     side of the tower, and each one reads as belonging to its device. Above and
     below are kept as fallbacks for the places the chrome leaves no side room.
     Every candidate is kept inside the view, so a long name is never cut.
     The candidates are tried nearest-first: level with the device at the
     smallest gap, then a little further out, then one pill-height up or down
     along the same lane. A narrow window leaves only a pill-wide lane beside a
     model, and the lane is often one step to the side of where the nearest spot
     lands; the label belongs in that lane, not on the model next door. */
  const spots = (L, px, py, own, right) => {
    const lw = L.w,
      lh = L.h,
      out = [];
    const cx = (l) => Math.min(Math.max(l, 8), Math.max(8, w - lw - 8)),
      cy = (t) => Math.min(Math.max(t, 8), Math.max(8, h - lh - 8));
    const at = (l, t, s) => out.push({ l: cx(l), t: cy(t), s });
    const top = own ? Math.min(py, own[1]) : py,
      bot = own ? Math.max(py, own[3]) : py,
      mid = own ? (own[1] + own[3]) / 2 - lh / 2 : py - lh / 2;
    const x0 = own ? own[0] : px,
      x1 = own ? own[2] : px;
    const gaps = [8, 22, 36, 52, 72],
      dys = [0, -lh * 0.55, lh * 0.55, -lh * 1.1, lh * 1.1];
    for (const g of gaps)
      for (const d of dys)
        for (const side of right ? [1, -1] : [-1, 1])
          at(
            side > 0 ? x1 + g : x0 - g - lw,
            mid + d,
            g + Math.abs(d) + (side > 0 === right ? 0 : 8),
          );
    // above and below the device, centred and then slid along its width
    for (const dx of [0, -lw / 2, lw / 2, -lw, lw])
      for (const t of [top - lh - 5, bot + 5])
        at(px - lw / 2 + dx, t, Math.abs(t - mid) + Math.abs(dx));
    out.sort((a, b) => a.s - b.s);
    return out.map((c) => ({
      r: [c.l, c.t, c.l + lw, c.t + lh],
      tf: `translate(${c.l.toFixed(1)}px,${c.t.toFixed(1)}px)`,
    }));
  };
  // which labels are on screen this frame
  const shown = [];
  for (const L of labelList) {
    if (!L.show || L.isoHide) {
      if (L.vis) {
        L.el.style.display = "none";
        L.vis = false;
      }
      continue;
    }
    v.copy(L.pos).project(camera);
    if (!(v.z < 1 && v.x > -1.1 && v.x < 1.1 && v.y > -1.1 && v.y < 1.1)) {
      if (L.vis !== false) {
        L.el.style.display = "none";
        L.vis = false;
      }
      continue;
    }
    if (L.el.style.display === "none") L.el.style.display = "";
    shown.push({ L, px: ((v.x + 1) / 2) * w, py: ((1 - v.y) / 2) * h });
  }
  // measure them all at once: a label whose text was rewritten is placed with
  // its real width, never with the width it had before
  for (const s of shown) {
    s.L.w = s.L.el.offsetWidth || 90;
    s.L.h = s.L.el.offsetHeight || 32;
  }
  // top of the view first: a label high up has less room, so it picks before
  // the labels of the devices under it
  shown.sort((a, b) => a.py - b.py);
  for (const s of shown) {
    const L = s.L,
      own = ownBox(L);
    let best = null,
      bestCost = Infinity;
    for (const c of spots(L, s.px, s.py, own, s.px >= siteX)) {
      const k = cost(c.r);
      if (k < bestCost) {
        bestCost = k;
        best = c;
        if (!k) break;
      }
    }
    // a device label always shows: if nothing is clear, the emptiest spot wins
    if (!best || (bestCost && !L.dev)) {
      L.el.style.display = "none";
      L.vis = false;
      continue;
    }
    taken.push(best.r);
    L.el.style.transform = best.tf;
    L.vis = true;
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

setMode("physical");
$("#hint").style.opacity = 1;
controls.autoRotate = !REDUCED && !CALM;
if (REDUCED || CALM) $("#tSpin").setAttribute("aria-pressed", "false");
startTween(HOME.pos, HOME.tgt, 2200);
requestAnimationFrame(frame);

// handy from the browser console while testing
window.__net = {
  devs,
  sites,
  links,
  eps,
  select,
  setMode,
  showFlow,
  showFlows,
  logicLinks,
  runFailure,
  computeFailure,
  showFailHome,
  buildPath,
  sim: SIMX,
};

// /3d/?view=sim opens the packet simulator, so the other pages can link to it
if (new URLSearchParams(location.search).get("view") === "sim") PKT.open();
