/* Live state from the monitor: device, link and host status, open incidents and their cable plans */
"use strict";

const LV = {
  ver: -1,
  st: null, // last /api/state
  me: null,
  timer: null,
  marks: new THREE.Group(), // crosses and rings on devices
  plan: new THREE.Group(), // cable plan tubes
  planLabels: [],
  incId: null, // incident shown in the panel
  hostIdx: null,
};
scene.add(LV.marks);
scene.add(LV.plan);
const LC = {
  down: 0xd93025,
  cut: 0x9aa5b1,
  pending: 0xe08a00,
  moved: 0x1f6fb2,
  verified: 0x1e9e57,
  hostDown: 0xd93025,
  hostCut: 0xb8c2cc,
};
const STEP_TXT = { pending: "To move", moved: "Moved, waiting for link", verified: "Link up" };

/* ---------------------------------------------------------------- markup */
document.body.insertAdjacentHTML(
  "beforeend",
  `<div id="live" class="glass" aria-live="polite">
    <div class="lv-top"><b>Live</b><span id="lvDemo" hidden>Demo data</span><span id="lvSrc" title="live update source">stream</span><span id="lvAge"></span></div>
    <div class="lv-cnt" id="lvCnt"></div>
    <nav class="lv-nav">
      <a href="/#/analysis">Analysis <b id="lvFind"></b></a><a href="/#/map">2D map</a><a href="/#/problems">Problems <b id="lvProb"></b></a><a href="/#/logs">Logs</a><a href="/#/incidents">Incidents</a><a href="/#/devices">Devices</a><a href="/#/hosts">Hosts</a><a href="/#/settings" id="lvSet" hidden>Settings</a><button type="button" id="lvOut">Sign out</button>
    </nav>
  </div>
  <div id="incbar" hidden></div>
  <div id="lvErr" hidden>Lost contact with the monitor server. Retrying…</div>`
);

/* ---------------------------------------------------------------- helpers */
const live = (name) => (LV.st && LV.st.devices[name]) || null;
const isDown = (name) => {
  const x = live(name);
  return !!x && (x.status === "down" || x.status === "unreachable");
};
function ago(iso) {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return Math.round(s) + "s";
  if (s < 3600) return Math.round(s / 60) + "m";
  if (s < 86400) return (s / 3600).toFixed(1) + "h";
  return Math.round(s / 86400) + "d";
}
const fmtBps = (b) =>
  b == null
    ? ""
    : b >= 1e9
      ? (b / 1e9).toFixed(1) + " Gb/s"
      : b >= 1e6
        ? (b / 1e6).toFixed(1) + " Mb/s"
        : b >= 1e3
          ? (b / 1e3).toFixed(0) + " kb/s"
          : Math.round(b) + " b/s";
const fmtUp = (s) =>
  s == null ? "" : s >= 86400 ? Math.floor(s / 86400) + "d " + Math.floor((s % 86400) / 3600) + "h" : Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m";
async function api(url, opts) {
  opts = opts || {};
  const r = await fetch(url, {
    method: opts.method || "GET",
    credentials: "same-origin",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401) {
    location.href = "/?next=3d";
    throw new Error("Login required");
  }
  const j = (r.headers.get("content-type") || "").includes("json") ? await r.json() : null;
  if (!r.ok) throw new Error((j && j.detail) || r.statusText);
  return j;
}
const posOf = (d) => (typeof curPos === "function" ? curPos(d) : d.pos);

// a red cross that always faces the camera
const crossTex = (() => {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 128;
  const g = cv.getContext("2d");
  g.strokeStyle = "#d93025";
  g.lineWidth = 15;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(22, 22);
  g.lineTo(106, 106);
  g.moveTo(106, 22);
  g.lineTo(22, 106);
  g.stroke();
  return new THREE.CanvasTexture(cv);
})();
function addCross(p, size) {
  const s = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: crossTex, depthTest: false, transparent: true })
  );
  s.position.copy(p);
  s.scale.set(size, size, 1);
  s.renderOrder = 10;
  LV.marks.add(s);
}
function addRing(p, r, color, opacity) {
  const m = new THREE.Mesh(
    new THREE.RingGeometry(r, r + 0.24, 40),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: opacity || 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.copy(p);
  m.position.y -= 0.45;
  m.userData.pulse = color === LC.down;
  LV.marks.add(m);
}
function clearGroup(g) {
  while (g.children.length) {
    const c = g.children.pop();
    if (c.geometry) c.geometry.dispose();
    if (c.material && c.material.map !== crossTex) c.material.dispose();
  }
}
function clearPlanLabels() {
  for (const L of LV.planLabels) {
    L.el.remove();
    const i = labelList.indexOf(L);
    if (i >= 0) labelList.splice(i, 1);
  }
  LV.planLabels = [];
}

/* ---------------------------------------------------------------- painting */
function saveDev(d) {
  if (!d._lv && d.body)
    d._lv = {
      color: d.body.color.getHex(),
      opacity: d.body.opacity,
      transparent: d.body.transparent,
    };
}
function restoreDev(d) {
  if (!d._lv) return;
  d.body.color.setHex(d._lv.color);
  d.body.opacity = d._lv.opacity;
  d.body.transparent = d._lv.transparent;
}
function linkDown(L) {
  // the console's change set first: the server says which of the touched links are down
  if (typeof SIMOV !== "undefined" && SIMOV && SIMOV.linkStates) {
    const st = SIMOV.linkStates[`${L.a.name}|${L.pa}|${L.b.name}|${L.pb}`];
    if (st) return st === "down";
  }
  if (isDown(L.a.name) || isDown(L.b.name)) return true;
  for (const [d, p] of [
    [L.a, L.pa],
    [L.b, L.pb],
  ]) {
    const x = live(d.name);
    const lp = x && x.ports && x.ports[String(p || "").replace(" (SFP)", "")];
    if (lp && lp.oper === "down") return true;
  }
  return false;
}
function hostState(e) {
  if (!LV.hostIdx) return null;
  const h = LV.hostIdx.get(e.name + "|" + (e.ip || "")) || LV.hostIdx.get(e.name);
  if (!h || h.status !== "down") return h ? h.status : null;
  const behind = e.conns.every((c) => isDown(c.dev.name));
  return behind ? "cut" : "down";
}
function unpaint() {
  for (const d of Object.values(devs)) restoreDev(d);
  for (const L of links)
    if (L.obj && L._lvc != null) {
      L.obj.material.color.setHex(L._lvc);
      L._lvc = null;
    }
  const ims = new Set();
  for (const e of eps)
    if (e.im && e._lvp) {
      e.im.setColorAt(e.idx, new THREE.Color(e.color));
      e._lvp = false;
      ims.add(e.im);
    }
  for (const im of ims) im.instanceColor.needsUpdate = true;
  clearGroup(LV.marks);
  clearGroup(LV.plan);
  clearPlanLabels();
  for (const s of Object.values(sites)) if (s.label) s.label.el.classList.remove("lv-bad", "lv-warn");
}
function paint() {
  if (LV.busy) return;
  unpaint();
  if (!LV.st || (typeof failState !== "undefined" && failState)) return;
  const badSite = new Map();
  // devices
  for (const d of Object.values(devs)) {
    const x = live(d.name);
    if (!x || !d.body || d.hidden) continue;
    saveDev(d);
    const P = posOf(d);
    if (x.status === "down") {
      d.body.color.setHex(LC.down);
      addCross(P.clone().add(new THREE.Vector3(0, 0.2, 0)), d.kind === "router" ? 2.6 : 3.4);
      addRing(P, 2.2, LC.down);
      badSite.set(d.site, "lv-bad");
    } else if (x.status === "unreachable") {
      d.body.color.setHex(LC.cut);
      d.body.transparent = true;
      d.body.opacity = 0.35;
      addRing(P, 1.8, LC.cut, 0.7);
      if (!badSite.has(d.site)) badSite.set(d.site, "lv-warn");
    } else if (x.maintenance) addRing(P, 1.8, LC.moved, 0.6);
  }
  // links: red when down, orange when a finding names them (bottleneck, flapping, errors, degraded transport)
  const hot = new Set();
  for (const f of LV.st.findings || [])
    for (const k of f.links || []) hot.add(`${k.a}|${k.ap}`), hot.add(`${k.b}|${k.bp}`);
  for (const L of links) {
    if (L.backup || !L.obj || !L.obj.material || !L.obj.material.color) continue;
    if (linkDown(L)) {
      L._lvc = L.obj.material.color.getHex();
      L.obj.material.color.setHex(LC.down);
    } else if (hot.has(`${L.a.name}|${L.pa}`) || hot.has(`${L.b.name}|${L.pb}`)) {
      L._lvc = L.obj.material.color.getHex();
      L.obj.material.color.setHex(0xf28c00);
    }
  }
  // hosts
  const ims = new Set();
  for (const e of eps) {
    if (!e.im) continue;
    const hs = hostState(e);
    if (hs === "down" || hs === "cut") {
      e.im.setColorAt(e.idx, new THREE.Color(hs === "down" ? LC.hostDown : LC.hostCut));
      e._lvp = true;
      ims.add(e.im);
      if (hs === "down" && !badSite.has(e.site)) badSite.set(e.site, "lv-warn");
    }
  }
  for (const im of ims) im.instanceColor.needsUpdate = true;
  for (const [s, cls] of badSite) if (s.label) s.label.el.classList.add(cls);
  // cable plans of open incidents
  for (const inc of LV.st.incidents || []) drawPlan(inc);
  // the console's change set is painted last: it is a simulation laid over the live picture
  if (typeof SIMOV !== "undefined" && SIMOV && typeof applySim === "function") applySim();
}
function endPos(step) {
  const D = devs[step.from_dev];
  if (devs[step.peer]) return posOf(devs[step.peer]);
  const e = D && D.site.epMap[step.peer];
  return e ? e.pos : null;
}
function drawPlan(inc) {
  const steps = (inc.plan && inc.plan.steps) || [];
  const count = new Map();
  steps.forEach((s, i) => {
    const st = (inc.steps[i] && inc.steps[i].state) || "pending";
    const to = devs[s.to_dev],
      a = endPos(s);
    if (!to || !a) return;
    const b = posOf(to);
    let curve;
    if (devs[s.peer] && devs[s.peer].site !== to.site) {
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.y = Math.max(a.y, b.y) + 6 + a.distanceTo(b) * 0.22;
      curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    } else curve = new THREE.LineCurve3(a, b);
    LV.plan.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(curve, curve.type === "LineCurve3" ? 2 : 48, 0.12, 6, false),
        new THREE.MeshBasicMaterial({
          color: LC[st] || LC.pending,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
        })
      )
    );
    const L = addLabel("lb-step " + st, String(i + 1), curve.getPoint(0.5), LC[st] || LC.pending, () =>
      showIncident(inc.id, i)
    );
    LV.planLabels.push(L);
    count.set(to, (count.get(to) || 0) + (st === "verified" ? 0 : 1));
  });
  for (const [d, n] of count) {
    const P = posOf(d);
    addRing(P, 2.4, n ? LC.pending : LC.verified);
    if (n) {
      const L = addLabel("lb-step tgt", `${n} to plug in`, P.clone().add(new THREE.Vector3(0, 1.6, 0)), LC.pending, () =>
        showIncident(inc.id)
      );
      LV.planLabels.push(L);
    }
  }
}

/* ---------------------------------------------------------------- bars */
function renderBars() {
  const S = LV.st;
  const c = { up: 0, down: 0, unreachable: 0, other: 0 };
  for (const x of Object.values(S.devices))
    c[x.status in c ? x.status : "other"]++;
  const hDown = Object.values(S.hosts).filter((h) => h.status === "down").length;
  const sev = {};
  for (const p of S.problems) if (!p.suppressed_by) sev[p.severity] = (sev[p.severity] || 0) + 1;
  $("#lvCnt").innerHTML =
    `<span class="c up"><b>${c.up}</b> up</span>` +
    `<span class="c dn"><b>${c.down}</b> down</span>` +
    `<span class="c cut"><b>${c.unreachable}</b> cut off</span>` +
    (c.other ? `<span class="c"><b>${c.other}</b> no data</span>` : "") +
    `<span class="c ${hDown ? "dn" : ""}"><b>${hDown}</b> hosts down</span>`;
  const np = S.problems.filter((p) => !p.suppressed_by).length;
  $("#lvProb").textContent = np || "";
  $("#lvFind").textContent = (S.findings || []).length || "";
  $("#lvDemo").hidden = !S.demo;
  const incs = S.incidents || [];
  const bar = $("#incbar");
  if (!incs.length) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.innerHTML = incs
    .map((i) => {
      const site = sites[i.site] ? sites[i.site].title : i.site;
      const pct = i.steps_total ? Math.round((100 * i.steps_done) / i.steps_total) : 0;
      return `<div class="ib"><b>${i.drill ? "Drill" : "Incident"}</b><span><strong>${esc(i.device)}</strong> is down at ${esc(site)}, ${ago(i.started)} ago.</span>
        ${i.steps_total ? `<span class="pg">Cables moved ${i.steps_done}/${i.steps_total}, link up on ${i.steps_verified}<i style="--p:${pct}%"></i></span>` : `<span>No backup ports in the plan.</span>`}
        <button type="button" data-lvinc="${i.id}">Show cable plan</button></div>`;
    })
    .join("");
}
$("#incbar").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-lvinc]");
  if (b) showIncident(+b.dataset.lvinc);
});
$("#lvOut").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } catch (e) {}
  location.href = "/";
});

/* ---------------------------------------------------------------- incident panel */
function showIncident(id, focusStep, refresh) {
  const inc = (LV.st.incidents || []).find((x) => x.id === id);
  if (!inc) return;
  if (!refresh) {
    if (typeof failState !== "undefined" && failState) clearFail();
    if (mode !== "physical") setMode("physical");
    stopFlow();
    clearHL();
    current = null;
    ring.visible = false;
  }
  LV.incId = id;
  panel.classList.add("open");
  $("#results").style.display = "none";
  const D = devs[inc.device];
  const P = inc.plan || {};
  const site = sites[inc.site] ? sites[inc.site].title : inc.site;
  head(
    (inc.drill ? "Drill" : "Incident") + " · device down " + ago(inc.started),
    inc.device,
    (live(inc.device) || {}).ip || (D && D.ip) || "",
    LC.down,
    `Site: <button type="button" data-site="${esc(inc.site)}">${esc(site)}</button> · <a href="/#/incident/${inc.id}" target="_blank">Open in monitor to print</a>`
  );
  const steps = P.steps || [];
  const done = inc.steps_done,
    ver = inc.steps_verified;
  const stepHtml = steps
    .map((s, i) => {
      const st = (inc.steps[i] && inc.steps[i].state) || "pending";
      const by = inc.steps[i] && inc.steps[i].by ? ` · ${esc(inc.steps[i].by)} ${ago(inc.steps[i].at)} ago` : "";
      return `<div class="step plan lv-${st}${focusStep === i ? " sel" : ""}" id="lvs${i}"><span class="n">${i + 1}</span>
        <div class="top"><span class="dst" style="text-decoration:none">${esc(s.peer)}</span>${s.label ? `<span class="tag">${esc(s.label)}</span>` : ""}${s.knc ? `<span class="tag k">KNC ${esc(s.knc)}</span>` : ""}${s.vlan != null && s.vlan !== "" ? `<span class="tag v">VLAN ${esc(s.vlan)}</span>` : ""}</div>
        <div class="io"><s>${esc(s.from_dev.replace(/^(DC|CC|BR)-/, ""))} ${esc(s.from_port)}</s> → <b>${esc(s.to_dev.replace(/^(DC|CC|BR)-/, ""))} ${esc(s.to_port)}</b></div>
        <div class="rm">${s.far_new ? `Far end moves too: ${esc(s.peer)} ${esc(s.peer_port || "")} → ${esc(s.far_new)}. ` : s.peer_port && s.peer_port !== "—" ? `Far end stays on ${esc(s.peer_port)}. ` : ""}${esc(s.note || "")}</div>
        <div class="lv-act"><span class="lv-st">${STEP_TXT[st]}${by}</span>${
          st === "pending"
            ? `<button type="button" class="chip" data-lvstep="${i}" data-to="moved">Mark moved</button>`
            : st === "moved"
              ? `<button type="button" class="chip" data-lvstep="${i}" data-to="pending">Undo</button>`
              : ""
        }</div></div>`;
    })
    .join("");
  const noSp = P.no_spare || [];
  const hNow = P.hosts_down_now || [],
    hAfter = P.hosts_down_after || [];
  pbody.innerHTML = `<p class="lead" style="font-size:14px;color:var(--text)">${
    !steps.length
      ? "No backup port exists for this device. It has to be replaced."
      : ver === steps.length
        ? "All moved cables report link up."
        : "Move these cables. Each step turns green by itself when the switch reports the new port up."
  }</p>
   <div class="stats"><div class="stat" style="--c:#d93025"><b>${steps.length - done}</b><span>To move</span></div><div class="stat" style="--c:#1f6fb2"><b>${done - ver}</b><span>Waiting for link</span></div><div class="stat" style="--c:var(--ok)"><b>${ver}</b><span>Link up</span></div></div>
   ${(P.notes || []).length ? `<div class="sec"><h4>What happens by itself</h4>${P.notes.map((n) => `<div class="warn low"><b>Automatic</b>${esc(n)}</div>`).join("")}</div>` : ""}
   ${steps.length ? `<div class="sec"><h4>Cable plan</h4><div class="rows">${stepHtml}</div></div>` : ""}
   ${noSp.length ? `<div class="sec"><h4>No backup port</h4><div class="warn"><b>These stay down</b>They wait until ${esc(inc.device)} is repaired or replaced.</div><div class="rows" style="margin-top:8px">${noSp.map((x) => `<div class="row" style="--rc:var(--fw)"><span class="pt">${esc(x.port)}</span><div class="top"><span class="dst">${esc(x.peer)}</span>${x.peer_port ? `<span class="dp">⇢ ${esc(x.peer_port)}</span>` : ""}</div><div class="meta"><span>${esc(x.role || "")}</span>${x.label ? `<span class="tag">${esc(x.label)}</span>` : ""}</div></div>`).join("")}</div></div>` : ""}
   ${(P.isolated_now || []).length ? `<div class="sec"><h4>Devices cut off</h4><div class="devlist">${P.isolated_now.map((n) => `<button type="button" data-inspect="${esc(n)}" style="--c:${(P.isolated_after || []).includes(n) ? "#d93025" : "var(--bk)"}"><span>${esc(n)}</span><code>${(P.isolated_after || []).includes(n) ? "stays cut" : "back after plan"}</code></button>`).join("")}</div></div>` : ""}
   ${hNow.length ? `<div class="sec"><h4>Hosts down now (${hNow.length}) · after the plan (${hAfter.length})</h4><div class="scroll"><table class="tbl"><thead><tr><th>Host</th><th>After plan</th></tr></thead><tbody>${hNow.map((h) => `<tr><td>${esc(h)}</td><td>${hAfter.includes(h) ? "still down" : "back"}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
   ${(inc.log || []).length ? `<div class="sec"><h4>Log</h4><div class="lv-log">${inc.log.slice().reverse().map((l) => `<div><time>${new Date(l.ts).toLocaleTimeString()}</time> ${esc(l.text)}</div>`).join("")}</div></div>` : ""}`;
  if (refresh) return;
  if (focusStep != null) {
    const el = $("#lvs" + focusStep);
    if (el) el.scrollIntoView({ block: "center" });
  } else pbody.scrollTop = 0;
  if (D) flyTo(posOf(D), Math.max(34, Math.min(70, D.site.size * 1.7)));
  controls.autoRotate = false;
  $("#tSpin").setAttribute("aria-pressed", "false");
}
pbody.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-lvstep]");
  if (b) {
    b.disabled = true;
    try {
      await api(`/api/incidents/${LV.incId}/steps/${b.dataset.lvstep}`, {
        method: "POST",
        body: { state: b.dataset.to },
      });
      const top = pbody.scrollTop;
      await poll(true);
      showIncident(LV.incId, +b.dataset.lvstep, true);
      pbody.scrollTop = top;
    } catch (e) {
      b.disabled = false;
      alertLine(e.message);
    }
    return;
  }
  const f = ev.target.closest("[data-lvdemo]");
  if (f) {
    f.disabled = true;
    try {
      await api(`/api/demo/${f.dataset.lvdemo}/${encodeURIComponent(f.dataset.name)}`, { method: "POST" });
      f.textContent = f.dataset.lvdemo === "fail" ? "Going down… (about 1.5 min)" : "Restoring…";
    } catch (e) {
      alertLine(e.message);
    }
  }
});
function alertLine(msg) {
  pbody.insertAdjacentHTML("afterbegin", `<div class="warn" style="margin-bottom:8px"><b>Not done</b>${esc(msg)}</div>`);
}

/* ---------------------------------------------------------------- device panel */
const _renderDevice = renderDevice;
renderDevice = function (d) {
  _renderDevice(d);
  LV.incId = null;
  const x = live(d.name);
  // a simulated change on this device, so the port states below are not mistaken for live ones
  const sv = typeof SIMOV !== "undefined" && SIMOV && SIMOV.ports ? SIMOV.ports[d.name] : null;
  if (sv) {
    const rows = Object.keys(sv).map((k) => {
      const p = sv[k], bits = [];
      if (p.admin === "down") bits.push("shut down");
      if (p.mode) bits.push(p.mode === "access" ? `access VLAN ${p.vlan}` : p.mode);
      if (p.ip !== undefined) bits.push(p.ip ? `ip ${p.ip}` : "no ip address");
      return `<div><b>${esc(k)}</b> ${esc(bits.join(", ") || "changed")}</div>`;
    });
    pbody.insertAdjacentHTML(
      "afterbegin",
      `<div class="sec simdev"><h4>Simulated change on this device</h4><div class="simdevlist">${rows.join("")}</div><button type="button" class="chip" data-simrevert="${esc(d.name)}">Revert this device</button><button type="button" class="chip" data-simopen="1">Impact report</button></div>`
    );
  }
  if (!x) return;
  const STX = {
    up: "Up",
    down: "Down",
    unreachable: "Cut off" + (x.cause ? " behind " + x.cause : ""),
    unknown: "Waiting for data",
    unmonitored: "Not monitored (no IP)",
  };
  const col = { up: "var(--ok)", down: "#d93025", unreachable: "#7b8794" }[x.status] || "var(--muted)";
  const kv = [
    ["Ping", x.rtt != null ? `${x.rtt} ms${x.loss ? ` · ${x.loss}% loss` : ""}` : x.status === "up" ? "" : "no reply"],
    ["CPU", x.cpu != null ? x.cpu + "%" : ""],
    ["Memory", x.mem != null ? x.mem + "%" : ""],
    ["Uptime", fmtUp(x.uptime)],
    ["SNMP", x.snmp_ok ? `OK · ${x.ports_matched || 0} ports matched` : x.snmp ? x.snmp_error || "no reply" : "not set"],
    ["HA", x.ha_members ? `${x.ha_members.join(", ")}${x.ha_sync === false ? " · out of sync" : ""}` : ""],
    ["Last seen", x.last_seen ? ago(x.last_seen) + " ago" : ""],
  ].filter((r) => r[1]);
  const demo = LV.st.demo && LV.me && LV.me.role === "admin" && !d.ghost;
  pbody.insertAdjacentHTML(
    "afterbegin",
    `<div class="sec lv-dev" style="--c:${col}"><h4>Live</h4>
      <div class="lv-badge"><i></i>${esc(STX[x.status] || x.status)}${x.maintenance ? " · maintenance" : ""}</div>
      <dl class="kv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <div class="lv-links"><a href="/#/device/${encodeURIComponent(d.name)}" target="_blank">Graphs and SNMP settings</a>${
        demo
          ? x.status === "down"
            ? `<button type="button" class="chip" data-lvdemo="restore" data-name="${esc(d.name)}">Restore (demo)</button>`
            : `<button type="button" class="chip" data-lvdemo="fail" data-name="${esc(d.name)}">Simulate failure (demo)</button>`
          : ""
      }</div></div>`
  );
  // live state on each port row and on the front panel
  d.ports.forEach((p, i) => {
    const lp = x.ports && x.ports[p.p];
    if (!lp) return;
    const row = pbody.querySelector("#r" + i);
    const st = lp.admin === "down" ? "shut" : lp.oper === "up" ? "up" : "down";
    if (row) {
      const meta = row.querySelector(".meta");
      if (meta)
        meta.insertAdjacentHTML(
          "afterbegin",
          `<span class="tag lv-p ${st}">${st === "up" ? "link up" : st === "shut" ? "shut" : "link down"}${st === "up" && lp.in_bps != null ? ` · ↓${fmtBps(lp.in_bps)} ↑${fmtBps(lp.out_bps)}` : ""}${lp.util != null && lp.util >= 1 ? ` · ${lp.util}%` : ""}</span>`
        );
    }
    const fb = pbody.querySelector(`.face button[data-port="${i}"]`);
    if (fb) fb.classList.add("lv-" + st);
  });
};

/* ---------------------------------------------------------------- hooks into the chart */
const _clearFail = clearFail;
clearFail = function () {
  const had = !!failState;
  _clearFail();
  if (had) paint();
};
const _runFailure = runFailure;
runFailure = function (D) {
  LV.busy = true;
  LV.incId = null;
  try {
    unpaint();
    _runFailure(D);
  } finally {
    LV.busy = false;
  }
  if (!failState) paint();
};
const _closePanel = closePanel;
closePanel = function () {
  LV.incId = null;
  _closePanel();
};
const _setMode = setMode;
setMode = function (m) {
  _setMode(m);
  paint();
};

/* ---------------------------------------------------------------- polling */
async function poll(force) {
  try {
    const s = await api(`/api/state?since=${force ? -1 : LV.ver}`);
    $("#lvErr").hidden = true;
    if (s.unchanged) return;
    applyState(s);
  } catch (e) {
    if (e.message !== "Login required") $("#lvErr").hidden = false;
  }
}

function applyState(s) {
  LV.lastOk = Date.now();  // the card's "updated Ns ago" follows the stream as well as the poll
  LV.ver = s.version;
  LV.st = s;
  LV.hostIdx = new Map();
  const byName = new Map();
  for (const k in s.hosts) {
    const [name] = k.split("|");
    LV.hostIdx.set(k, s.hosts[k]);
    byName.set(name, byName.has(name) ? null : s.hosts[k]);
  }
  for (const [n, h] of byName) if (h && !LV.hostIdx.has(n)) LV.hostIdx.set(n, h);
  renderBars();
  paint();
  if (typeof PKT !== "undefined") PKT.liveChanged();
  // keep an open panel in step with the new data
  if (panel.classList.contains("open") && !(typeof failState !== "undefined" && failState)) {
    if (typeof SIMX !== "undefined" && SIMX.simView && SIMX.simView()) {
      const top = pbody.scrollTop;
      SIMX.renderImpact();
      pbody.scrollTop = top;
    } else if (LV.incId != null) {
      if ((s.incidents || []).some((i) => i.id === LV.incId)) {
        const top = pbody.scrollTop;
        showIncident(LV.incId, null, true);
        pbody.scrollTop = top;
      }
    } else if (current && current.net && current.ports) {
      const top = pbody.scrollTop;
      renderDevice(current);
      pbody.scrollTop = top;
    }
  }
}

/* ---------------------------------------------------------------- server push
   /api/stream is the same payload as /api/state, sent the moment STATE changes, so a device
   going down shows up here at once instead of at the next 4 s poll. The poll stays as the
   fallback: it takes over when the stream cannot open, and a watchdog starts it when a stream
   goes quiet without saying so (a buffering proxy, a slept laptop). */
const STREAM = { es: null, poll: null, watch: null, retry: null, last: 0 };

function liveSource(text, ok) {
  const el = document.getElementById("lvSrc");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("poll", !ok);
  el.title = ok ? "Server push: the chart updates the moment the monitor sees a change"
                : "Server push is down: falling back to polling /api/state every 4 s";
}

function startPolling() {
  if (STREAM.poll) return;
  liveSource("poll 4 s", false);
  STREAM.poll = setInterval(() => poll(false), 4000);
}

function stopPolling() {
  clearInterval(STREAM.poll);
  STREAM.poll = null;
}

function connectStream() {
  if (!("EventSource" in window)) { startPolling(); return; }
  try {
    STREAM.es = new EventSource("/api/stream");
  } catch (e) { startPolling(); return; }
  const alive = () => { STREAM.last = Date.now(); stopPolling(); liveSource("stream", true); };
  STREAM.es.addEventListener("state", (e) => {
    alive();
    try { applyState(JSON.parse(e.data)); } catch (err) { /* a torn frame: the next one is whole */ }
  });
  STREAM.es.addEventListener("ping", alive);
  STREAM.es.onerror = () => {
    // Any error: poll until a frame proves the stream is back. EventSource retries a dropped
    // connection by itself; a refused one (CLOSED) needs a new object after a back-off.
    startPolling();
    if (STREAM.es && STREAM.es.readyState === EventSource.CLOSED) reconnectStream();
  };
}

function reconnectStream() {
  clearTimeout(STREAM.retry);
  if (STREAM.es) { try { STREAM.es.close(); } catch (e) { /* already gone */ } STREAM.es = null; }
  STREAM.retry = setTimeout(connectStream, 15000);
}

function startLive() {
  STREAM.last = Date.now();
  connectStream();
  STREAM.watch = setInterval(() => {
    if (Date.now() - STREAM.last > 20000) {  // no frame and no ping: poll meanwhile, try again
      startPolling();
      reconnectStream();
    }
  }, 5000);
}

setInterval(() => {
  if (LV.lastOk) $("#lvAge").textContent = "updated " + ago(new Date(LV.lastOk).toISOString()) + " ago";
  // pulse the rings of failed devices
  const k = 0.55 + 0.4 * Math.sin(performance.now() / 260);
  for (const m of LV.marks.children) if (m.userData.pulse) m.material.opacity = k;
}, 120);
(async () => {
  try {
    LV.me = await api("/api/me");
    $("#lvSet").hidden = LV.me.role !== "admin";
  } catch (e) {
    return;
  }
  await poll(true);
  startLive();
})();
window.__live = { LV, poll, paint, showIncident, STREAM };
