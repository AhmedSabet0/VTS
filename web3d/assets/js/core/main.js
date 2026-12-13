/* Render loop and start-up */
"use strict";

/* ---------------------------------------------------------------- loop */
let viewOffset = 0;
function applyView() {
  const w = innerWidth,
    h = innerHeight;
  camera.aspect = w / h;
  if (Math.abs(viewOffset) > 0.5) camera.setViewOffset(w, h, viewOffset, 0, w, h);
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
function targetOffset() {
  if (innerWidth <= 860) return 0;
  return ((panel.classList.contains("open") ? 446 : 0) - 230) / 2;
}

const v = new THREE.Vector3();
let last = performance.now(),
  nearSite = null,
  labelsDirty = false;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (tween) {
    const k = Math.min(1, (now - tween.s) / tween.d),
      e = ease(k);
    camera.position.lerpVectors(tween.p0, tween.p1, e);
    controls.target.lerpVectors(tween.t0, tween.t1, e);
    if (k >= 1) tween = null;
  }
  const want = targetOffset();
  if (Math.abs(want - viewOffset) > 0.5) {
    viewOffset = REDUCED ? want : viewOffset + (want - viewOffset) * Math.min(1, dt * 6);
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
    nearSite = best;
    labelsDirty = false;
  }
  if (flowRun) tickFlow(dt);

  // move the HTML labels to where their 3D point lands on screen
  const w = innerWidth,
    h = innerHeight;
  for (const L of labelList) {
    if (!L.show || L.isoHide) {
      if (L.vis) {
        L.el.style.display = "none";
        L.vis = false;
      }
      continue;
    }
    v.copy(L.pos).project(camera);
    const on = v.z < 1 && v.x > -1.1 && v.x < 1.1 && v.y > -1.1 && v.y < 1.1;
    if (on) {
      const x = (((v.x + 1) / 2) * w).toFixed(1),
        y = (((1 - v.y) / 2) * h).toFixed(1);
      L.el.style.transform = `translate(-50%,-100%) translate(${x}px,${y}px)`;
      if (!L.vis) {
        L.el.style.display = "";
        L.vis = true;
      }
    } else if (L.vis !== false) {
      L.el.style.display = "none";
      L.vis = false;
    }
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
