/* Hover and click on the 3D scene */
"use strict";

/* ---------------------------------------------------------------- pointer */
// an object counts only if it and every parent are showing
function shown(o) {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
}
const ray = new THREE.Raycaster();
ray.params.Line.threshold = 0.45;
const mouse = new THREE.Vector2(),
  tip = $("#tip"),
  cvs = renderer.domElement;
function hit(ev) {
  const r = cvs.getBoundingClientRect();
  mouse.set(
    ((ev.clientX - r.left) / r.width) * 2 - 1,
    -((ev.clientY - r.top) / r.height) * 2 + 1,
  );
  ray.setFromCamera(mouse, camera);
  if (mode === "map" && typeof MAP !== "undefined" && MAP) return MAP.hitTest();
  const hs = ray.intersectObjects(pick.filter(shown), false);
  let siteHit = null,
    linkHit = null;
  // a port first, then the cable next to the pointer unless a device stands in front of it
  const body = hs.find((h) => h.object.userData.eps || (h.object.userData.obj && h.object.userData.obj.net)),
    dev = body && body.object.userData.obj,
    p = dev && DEVICE.portUnder(dev, ray.ray);
  if (p && p.st === "Active" && (p._cable || p._link || p._ep)) return { isPort: true, d: dev, p };
  const near = TRACE.at(ev.clientX, ev.clientY, ev.pointerType === "touch" ? 16 : 7);
  if (near && (!body || near.depth < body.distance + 0.6)) return near.c.L || near.c;
  if (p) return { isPort: true, d: dev, p };
  for (const h of hs) {
    if (h.object.isInstancedMesh)
      return h.object.userData.eps[h.instanceId];
    const o = h.object.userData.obj;
    if (o.net) return o;
    if (o.isLink) {
      linkHit = linkHit || o;
      continue;
    }
    siteHit = siteHit || o;
  }
  return linkHit || siteHit;
}
function linkTip(L) {
  if (L.logical) return (LINKTXT[L.cls] || ["Link"])[0];
  return (L.pa || "") + " ↔ " + (L.pb || "");
}
// what a port is for, in one line
function portTip(p, far) {
  const L = p._link,
    peer = L ? (L.a.ports && L.a.ports.includes(p) ? [L.b, L.pb] : [L.a, L.pa]) : null;
  const to = !far ? "" : peer ? "to " + shortName(peer[0]) + " " + (peer[1] || "") : p._ep ? "to " + p._ep.name : "";
  return [to || (far ? p.st : ""), p.vlan != null ? "VLAN " + p.vlan : "", p.label || ""].filter(Boolean).join(" · ") || "Cable";
}
let down = null;
cvs.addEventListener("pointerdown", (ev) => {
  down = [ev.clientX, ev.clientY];
  tween = null;
});
cvs.addEventListener("pointerup", (ev) => {
  if (!down) return;
  const moved = Math.hypot(ev.clientX - down[0], ev.clientY - down[1]);
  down = null;
  if (moved > 6) return;
  const o = hit(ev);
  if (!o) return;
  if (o.pts) return selectCable(o);
  if (o.isPort) {
    if (mode === "failure") return select(o.d);
    select(o.d, { stay: true });
    return highlightPort(o.d, o.d.ports.indexOf(o.p));
  }
  select(o, { stay: !!o.cable });
});
cvs.addEventListener("pointermove", (ev) => {
  if (ev.pointerType === "touch" || down) {
    tip.style.display = "none";
    return;
  }
  const o = hit(ev);
  if (mode === "physical")
    TRACE.hover(!o ? null : o.pts ? [o] : o.isPort ? [o.p._cable] : o.cable ? [o.cable] : o.conns ? cablesOf(o) : null);
  cvs.style.cursor = o ? "pointer" : "grab";
  if (!o) {
    tip.style.display = "none";
    return;
  }
  tip.innerHTML = o.mapSite
    ? `<b>${esc(o.s.title)}</b><br><span>${o.s.devices.length} network devices · ${o.s.endpoints.length} hosts · click to zoom in</span>`
    : o.pts
      ? `<b>${esc(shortName(o.a))} ${esc(o.pa.p)} ↔ ${esc(o.host.name)}</b><br><span>${esc(portTip(o.pa))}</span>`
    : o.isPort
      ? `<b>${esc(shortName(o.d))} ${esc(o.p.p)}</b><br><span>${esc(portTip(o.p, true))}</span>`
    : o.isLink
      ? `<b>${esc(shortName(o.a))} ↔ ${esc(shortName(o.b))}</b><span>${esc(linkTip(o))}</span>`
      : o.devices
        ? `<b>${esc(o.title)}</b><br><span>${o.devices.length} devices · ${o.endpoints.length} hosts</span>`
        : `<b>${esc(o.name)}</b>${o.ip ? `<code>${esc(o.ip)}</code>` : ""}<span>${esc(o.net ? KIND[o.kind].label : (o.role || "Host") + (o.vlan != null ? " · VLAN " + o.vlan : ""))}</span>`;
  tip.style.display = "block";
  tip.style.left = Math.min(ev.clientX + 14, innerWidth - 290) + "px";
  tip.style.top = ev.clientY + 16 + "px";
});
cvs.addEventListener("pointerleave", () => {
  tip.style.display = "none";
  TRACE.hover(null);
});
cvs.addEventListener(
  "wheel",
  () => {
    tween = null;
  },
  { passive: true },
);
