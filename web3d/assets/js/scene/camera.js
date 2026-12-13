/* Camera moves */
"use strict";

/* ---------------------------------------------------------------- camera */
let tween = null;
function flyTo(target, dist, dur) {
  const dir = camera.position.clone().sub(controls.target);
  dir.y = Math.max(dir.y, dir.length() * 0.45);
  dir.normalize();
  const to = target.clone().add(dir.multiplyScalar(dist));
  startTween(to, target, dur);
}
function startTween(toPos, toTgt, dur) {
  if (REDUCED) {
    camera.position.copy(toPos);
    controls.target.copy(toTgt);
    return;
  }
  tween = {
    p0: camera.position.clone(),
    t0: controls.target.clone(),
    p1: toPos.clone(),
    t1: toTgt.clone(),
    s: performance.now(),
    d: dur || 1100,
  };
}
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// camera buttons
$("#tSpin").addEventListener("click", (ev) => {
  controls.autoRotate = !controls.autoRotate;
  ev.currentTarget.setAttribute("aria-pressed", controls.autoRotate);
});
$("#home").addEventListener("click", () => {
  closePanel();
  startTween(HOME.pos, HOME.tgt, 1300);
});
