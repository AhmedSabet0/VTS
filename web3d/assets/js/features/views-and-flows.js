/* Physical and logical views, traffic flows */
"use strict";

/* ---------------------------------------------------------------- views and flows */
let mode = "physical";
const MODE_TXT = {
  physical:
    "<b>Physical.</b> Every cable from the port mapping. Drag to orbit, scroll to zoom, point at a cable or a port to follow it.",
  logical:
    "<b>Logical connections.</b> Stacks and HA pairs are one node. Yellow is VPN 0 transport, green VPN 1 service, purple VPN 500 management, teal the OSPF underlay. Click a line or a device to read its VLANs and subnets.",
  failure:
    "<b>Failure test.</b> Click a device to take it down. Red is down, amber comes back after a cable move, green lines are the moves to make.",
};
const LEG = {
  physical: [
    "Links",
    [
      ["--mpls", "MPLS"],
      ["--p1", "Private1"],
      ["--mgmt", "Management"],
      ["--fw", "Firewall"],
      ["--canal", "Underlay"],
      [css(C.lan), "Trunk / LAN"],
    ],
  ],
  logical: [
    "Logical connections",
    [
      [css(VC.vpn0), "VPN 0 transport"],
      [css(VC.vpn1), "VPN 1 service"],
      [css(VC.vpn500), "VPN 500 mgmt"],
      [css(VC.service), "FW service VLANs"],
      ["--canal", "OSPF underlay"],
      ["--mpls", "mpls /31"],
      ["--p1", "private1 /31"],
      [css(C.lan), "802.1Q trunk"],
    ],
  ],
  failure: [
    "Failure test",
    [
      ["#ff3b30", "Down"],
      ["#ffc857", "Back after a move"],
      ["#3ee58f", "Cable move"],
      [css(C.lan), "Reserved port"],
    ],
  ],
};
const curPos = (d) => (mode === "logical" && d.lposW ? d.lposW : d.pos);
function setMode(m) {
  clearFail();
  mode = m;
  const phys = m === "physical" || m === "failure",
    merged = !phys;
  document
    .querySelectorAll("[data-mode]")
    .forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === m));
  for (const k in sites) {
    const s = sites[k];
    const ep = phys || k === "X-T6";
    if (s.im) s.im.visible = ep;
    s.epOn = ep;
    if (s.epLines) s.epLines.visible = ep;
    s.rackG.visible = phys;
    const L = LSITE[k],
      sub = s.label.el.querySelector(".sub");
    let t = "";
    if (m === "logical")
      t = LUSW[k]
        ? "OSPF 1 area 0 · Lo99 " + LUSW[k][0][1]
        : L
          ? "mpls " +
            L.mpls.replace("100.64.", "").replace("/31", "") +
            " · private1 " +
            L.p1.replace("100.64.", "").replace("/31", "")
          : k === "BR-GOV" || k === "X-T6"
            ? "cascaded, no WAN edge"
            : "";
    sub.textContent = t;
  }
  for (const L of links) if (!L.backup) L.obj.visible = phys;
  backupGroup.visible = (m === "physical" && backupOn) || m === "failure";
  logicG.visible = m === "logical";
  for (const n in devs) {
    const d = devs[n];
    d.mesh.visible = d.hidden ? merged : true;
    if (d.stack) {
      d.stack.visible = merged;
      d.model.visible = !merged;
    }
    if (d.twin) {
      if (d.primary) {
        d.mesh.position.copy(merged ? d.lpm : d.lp0);
        d.label.pos.copy(curPos(d));
        d.label.pos.y += 1.1;
        d.label.el.innerHTML = merged
          ? esc(shortName(d).replace(/0[12]$/, "")) +
            `<small>${d.kind === "fw" ? "HA pair" : "stack"}</small>`
          : esc(shortName(d)) +
            (d.hw && d.hw.model
              ? `<small>${esc(d.hw.model.split(" ")[0])} · ${d.hw.total}p</small>`
              : "") +
            (d.ip ? `<small>${esc(d.ip)}</small>` : "");
      } else d.mesh.visible = !merged;
    }
  }
  globalLL.forEach((l) => (l.show = m === "logical"));
  $("#hint").innerHTML = MODE_TXT[m];
  $("#hint").style.opacity = 1;
  drawLegend();
  $("#tBackup").style.display = m === "physical" ? "" : "none";
  labelsDirty = true;
  clearHL();
  syncDock();
  // the console's change set is painted on whichever view is on screen, logical included
  if (typeof applySim === "function") applySim();
}
/* the key to the colours. With a colour for each cable, the types that only run inside a site have
   no colour of their own to explain */
const wanTypes = new Set(links.filter((l) => l.inter && !l.backup).map((l) => l.cls));
function drawLegend() {
  const m = mode === "map" ? "physical" : mode,
    each = m === "physical" && CABLING.by() === "each";
  $("#legT").textContent = LEG[m][0];
  $("#leg").innerHTML =
    LEG[m][1]
      .filter(([c]) => !each || (c.startsWith("--") && wanTypes.has(c.slice(2))))
      .map(([c, t]) => `<li style="--c:${c.startsWith("--") ? "var(" + c + ")" : c}"><i></i>${t}</li>`)
      .join("") + (each ? `<li class="each"><i></i>Inside a site, each cable</li>` : "");
  $("#hue").style.display = m === "logical" ? "none" : "";
  document.querySelectorAll("[data-hue]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.hue === CABLING.by()));
  syncDock();
}
// the legend dock changes height with the view (and with the window): the sites rail
// is sized from it so the two cards never overlap
function syncDock() {
  const d = $(".dock");
  document.documentElement.style.setProperty("--dockH", (d ? d.offsetHeight : 0) + "px");
}
if (window.ResizeObserver) new ResizeObserver(syncDock).observe($(".dock"));
syncDock();
const flowG = new THREE.Group();
scene.add(flowG);
const packet = new THREE.Mesh(
  new THREE.SphereGeometry(0.75, 20, 14),
  new THREE.MeshBasicMaterial({ color: PLAIN ? 0xe08a00 : 0xffffff })
);
packet.add(
  new THREE.Mesh(
    new THREE.SphereGeometry(1.5, 20, 14),
    new THREE.MeshBasicMaterial({
      color: GOLD,
      transparent: true,
      opacity: 0.35,
      blending: ADD,
      depthWrite: false,
    })
  )
);
packet.visible = false;
scene.add(packet);
let flowRun = null;
function stopFlow() {
  flowRun = null;
  packet.visible = false;
  while (flowG.children.length) flowG.children.pop().geometry.dispose();
}
function openPanel() {
  current = null;
  clearHL();
  ring.visible = false;
  panel.classList.add("open");
  $("#results").style.display = "none";
  $("#rail").classList.remove("open");
  controls.autoRotate = false;
  $("#tSpin").setAttribute("aria-pressed", "false");
  pbody.scrollTop = 0;
}
function showFlows() {
  stopFlow();
  clearFail();
  if (mode === "failure") setMode("logical");
  openPanel();
  setDim(false);
  head(
    "How traffic moves",
    "Traffic flows",
    "",
    C.canal,
    "Pick a flow. A packet walks the path and every hop shows which routing instance carries it."
  );
  pbody.innerHTML =
    pathPicker() +
    `<div class="sec"><h4>Ready-made flows</h4></div><div class="flowlist">${FLOWS.map((f, i) => `<button type="button" data-flow="${i}"><b>${i + 1}. ${esc(f.t)}</b><span>${esc(f.d)} ${f.hops.length} hops.</span></button>`).join("")}</div>`;
}
const instColor = (t) =>
  /VDOM/.test(t)
    ? css(VC.transport)
    : /500|512/.test(t)
      ? css(VC.vpn500)
      : /VPN 1$/.test(t)
        ? css(VC.vpn1)
        : /VPN 0/.test(t)
          ? css(VC.vpn0)
          : /VPN 1/.test(t)
            ? css(VC.vpn1)
            : /OSPF/.test(t)
              ? css(VC.ospf)
              : css(VC.l2);
function showFlow(i) {
  const F = typeof i === "number" ? FLOWS[i] : i;
  stopFlow();
  if (mode !== F.mode) setMode(F.mode);
  openPanel();
  setDim(true);
  head(
    typeof i === "number"
      ? "Traffic flow " + (i + 1)
      : "Path between two sites · " + (pathSel.c === "mpls" ? "mpls" : "private1"),
    F.t,
    "",
    C.canal,
    esc(F.d)
  );
  pbody.innerHTML = `<button type="button" class="back" data-flows="1">← All flows</button><div class="rows">${F.hops
    .map(
      (h, j) => `<div class="step" id="st${j}"><span class="n">${j + 1}</span>
    <div class="top"><button class="dst" type="button" data-hop="${esc(h[0])}">${esc(h[0])}</button><span class="inst" style="--vc:${instColor(h[1])}">${esc(h[1])}</span></div>
    <div class="io">${esc(h[2])}</div>${h[3] ? `<div class="rm">${esc(h[3])}</div>` : ""}</div>`
    )
    .join("")}</div>${F.after ? `<p class="lead">${esc(F.after)}</p>` : ""}`;
  const tl = [],
    box = new THREE.Box3();
  let prev = null;
  F.hops.forEach((h, j) => {
    const d = devs[h[0]];
    if (!d) return;
    const P = curPos(d);
    box.expandByPoint(P);
    if (prev && prev !== d) {
      const a = curPos(prev),
        b = P,
        dist = a.distanceTo(b);
      let curve;
      if (prev.site !== d.site) {
        const mid = a.clone().add(b).multiplyScalar(0.5);
        mid.y = Math.max(a.y, b.y) + 5 + dist * 0.2;
        curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      } else curve = mode === "logical" ? new THREE.LineCurve3(a, b) : siteCurve(prev, d);
      flowG.add(
        new THREE.Mesh(
          new THREE.TubeGeometry(curve, curve.type === "LineCurve3" ? 2 : 56, 0.24, 6, false),
          new THREE.MeshBasicMaterial({
            color: GOLD,
            transparent: true,
            opacity: 0.9,
            blending: ADD,
            depthWrite: false,
          })
        )
      );
      tl.push({ curve, dur: Math.max(0.5, Math.min(2.4, dist / 38)), step: j - 1 });
    }
    tl.push({ pos: P, dur: REDUCED ? 1.6 : 1.0, step: j });
    prev = d;
  });
  flowRun = { tl, i: 0, t: 0, step: -1 };
  packet.visible = true;
  const c = box.getCenter(new THREE.Vector3()),
    r = box.getSize(new THREE.Vector3()).length();
  startTween(
    c
      .clone()
      .add(new THREE.Vector3(0.5, 0.72, 0.62).normalize().multiplyScalar(Math.max(80, r * 1.7))),
    c,
    1300
  );
}
function tickFlow(dt) {
  const R = flowRun;
  let seg = R.tl[R.i];
  R.t += dt;
  while (R.t > seg.dur) {
    R.t -= seg.dur;
    R.i = (R.i + 1) % R.tl.length;
    seg = R.tl[R.i];
  }
  if (seg.curve) packet.position.copy(seg.curve.getPointAt(Math.min(1, R.t / seg.dur)));
  else {
    packet.position.copy(seg.pos);
    packet.position.y += 0.9;
  }
  if (!seg.curve && seg.step !== R.step) {
    R.step = seg.step;
    pbody.querySelectorAll(".step.sel").forEach((x) => x.classList.remove("sel"));
    const el = pbody.querySelector("#st" + R.step);
    if (el) {
      el.classList.add("sel");
      el.scrollIntoView({ block: "nearest", behavior: REDUCED ? "auto" : "smooth" });
    }
  }
}
