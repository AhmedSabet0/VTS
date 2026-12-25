/* NetTwin front end. Plain JS, no build step. */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const SVGNS = "http://www.w3.org/2000/svg";

let ME = null, TOPO = null, LIVE = null, VERSION = -1, DRILL = null;
let SELECTED = null, ROUTE = "map";
const DEV = {}; // name -> topology device
const SITE = {};

/* ---------------- api ---------------- */
async function api(path, opts = {}) {
  const o = { credentials: "same-origin", headers: {}, ...opts };
  if (o.body && typeof o.body !== "string") { o.body = JSON.stringify(o.body); o.headers["Content-Type"] = "application/json"; }
  const r = await fetch(path, o);
  if (r.status === 401 && !path.endsWith("/login")) { showLogin(); throw new Error("Login required"); }
  const ct = r.headers.get("content-type") || "";
  const data = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data && data.detail) || r.statusText);
  return data;
}
function toast(msg, ms = 3000) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}
const isAdmin = () => ME && ME.role === "admin";

/* ---------------- formatting ---------------- */
function fmtBps(v) {
  if (v == null) return "";
  const u = ["bps", "Kbps", "Mbps", "Gbps"]; let i = 0;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return v.toFixed(v < 10 && i ? 1 : 0) + " " + u[i];
}
function fmtDur(sec) {
  if (sec == null) return "";
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : `${sec}s`;
}
const since = (iso) => iso ? fmtDur((Date.now() - new Date(iso)) / 1000) : "";
const fmtTime = (iso) => iso ? new Date(iso).toLocaleString() : "";
const shortName = (n) => (n.match(/(U-SW\d+|A-SW\d+|SW\d+|CE\d+|FW\d+)$/) || [n])[0];
const stLabel = { up: "Up", down: "Down", unreachable: "Unreachable", unknown: "Unknown", unmonitored: "Not monitored" };
const dot = (s) => `<span class="st"><i class="dot ${esc(s)}"></i>${esc(stLabel[s] || s || "")}</span>`;
// the red sign beside a name Zabbix reports a risk on
const riskMark = (key) => { const l = ZBX.level(key); return l ? `<span class="zx-mark${l < 3 ? " low" : ""}" title="${esc(ZBX.on(key).map((p) => p.name).join("\n"))}">${ZBX.SIGN}</span>` : ""; };
const siteName = (k) => (SITE[k] && SITE[k].name) || k;

/* ---------------- login ---------------- */
function showLogin() {
  stopPolling();
  clearInterval(STREAM.watch);
  if (STREAM.es) { try { STREAM.es.close(); } catch (e) { /* already gone */ } STREAM.es = null; }
  clearTimeout(STREAM.retry);
  $("#app").classList.add("hidden"); $("#login").classList.remove("hidden");
  document.body.classList.add("signed-out");
}
$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api("/api/login", { method: "POST", body: { username: f.get("username"), password: f.get("password") } });
    $("#loginErr").textContent = ""; start();
  } catch (err) { $("#loginErr").textContent = err.message; }
});
SHELL.mount({
  password: passwordDialog,
  signout: async () => { await api("/api/logout", { method: "POST" }).catch(() => {}); showLogin(); },
});
function passwordDialog() {
  if (ME && ME.remote_auth) {
    modal(`<h2>Password</h2><p class="muted">Passwords are managed centrally via Remote Auth (GitHub Gist). Update the remote auth JSON to change the shared password for all users.</p>
      <div class="form-row"><button type="button" class="btn primary" id="mClose">OK</button></div>`);
    return;
  }
  modal(`<h2>Change password</h2><p class="muted">Signed in as <b>${esc(ME.username)}</b></p>
    <form id="myPwForm">
      <div class="form-row"><label>Current password<input name="current_password" type="password" autocomplete="current-password" required></label></div>
      <div class="form-row"><label>New password (8+ chars)<input name="new_password" type="password" minlength="8" autocomplete="new-password" required></label>
      <label>Confirm password<input name="confirm_password" type="password" minlength="8" autocomplete="new-password" required></label></div>
      <p id="myPwErr" class="err"></p>
      <div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" id="mClose">Cancel</button></div>
    </form>`);
  $("#myPwForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (f.new_password !== f.confirm_password) { $("#myPwErr").textContent = "Passwords do not match"; return; }
    try {
      await api("/api/me/password", { method: "POST", body: { current_password: f.current_password, new_password: f.new_password } });
      closeModal(); toast("Password updated");
    } catch (err) { $("#myPwErr").textContent = err.message; }
  };
}

async function start() {
  ME = await api("/api/me");
  // the 3D chart is the home page; the 2D pages open by their own address (#/map, #/problems ...)
  if (!location.hash || new URLSearchParams(location.search).get("next") === "3d") {
    location.replace("/3d/");
    return;
  }
  document.body.classList.remove("signed-out");
  $("#login").classList.add("hidden"); $("#app").classList.remove("hidden");
  SHELL.user(ME);
  TOPO = await api("/api/topology");
  TOPO.devices.forEach((d) => (DEV[d.name] = d));
  TOPO.sites.forEach((s) => (SITE[s.key] = s));
  layoutMap();
  await loadSim();
  await poll(true);
  startLive();
  route();
}

async function poll(force) {
  try {
    const s = await api(`/api/state?since=${force ? -1 : VERSION}`);
    if (s.unchanged) return;
    applyState(s);
  } catch (e) { /* network hiccup: next poll retries */ }
}

function applyState(s) {
  LIVE = s; VERSION = s.version;
  renderSummary(); renderBanner(); renderSimBanner();
  if (ROUTE === "map") updateMap();
  else if (["overview", "problems", "incident", "devices", "hosts"].includes(ROUTE) && !document.activeElement.closest("form, .modal")) route(true);
  if (SELECTED && !$("#drawer").classList.contains("hidden")) openDevice(SELECTED, true);
}

/* ---------------- live updates ----------------
   The server pushes the same payload as /api/state over /api/stream (server-sent events) the
   moment STATE changes, so a device going down or a port dropping appears at once instead of
   at the next 4 s tick. The poll is still there as the fallback: it takes over when the stream
   cannot open, and a watchdog starts it when a stream goes quiet without saying so (a proxy
   that buffers, a laptop that slept). */
const STREAM = { es: null, poll: null, watch: null, retry: null, last: 0 };

function liveSource(ok) { SHELL.source(ok ? "push" : "poll"); }

function startPolling() {
  if (STREAM.poll) return;
  liveSource(false);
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
  const alive = () => { STREAM.last = Date.now(); stopPolling(); liveSource(true); };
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

/* ---------------- the console's change set ----------------
   It is made in the console on the 3D chart and kept in this browser tab, not on the server: the
   tab holds it and posts it here, and the answer is the overlay these pages draw. A reload starts
   from the live network because the tab no longer holds a change set. */
let SIMDATA = null;
const SIM = () => SIMDATA;
async function loadSim() {
  const rows = SIMSTORE.rows();
  if (!rows.length) return;
  try {
    SIMDATA = await api("/api/sim/evaluate", { method: "POST", body: { changes: rows } });
  } catch (e) {
    SIMDATA = null; // a set this build no longer understands: the map shows the live network
  }
}
async function openSimReport() {
  const rows = SIMSTORE.rows();
  if (!rows.length) return toast("No change set in this tab");
  try {
    const r = await fetch("/api/sim/report", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes: rows }),
    });
    if (!r.ok) throw new Error(r.statusText);
    const page = await r.text();
    const w = window.open("", "_blank");
    if (!w) return toast("Allow pop-ups for this site to open the report");
    w.document.open(); w.document.write(page); w.document.close();
  } catch (e) {
    toast("Could not build the report: " + e.message);
  }
}
const simLinkKey = (L) => `${L.a}|${L.ap}|${L.b}|${L.bp}`;
function simWhy(name) {
  const s = SIM();
  if (!s || !s.impact) return "";
  const d = (s.impact.devices_lost || []).find((x) => x.name === name);
  return d ? d.why || "" : "";
}
function renderSimBanner() {
  const b = $("#simBanner");
  if (!b) return;
  const s = SIM();
  const n = s && s.changes ? s.changes.length : 0;
  if (!n) {
    b.classList.add("hidden");
    b.innerHTML = "";
    document.body.classList.remove("has-sim");
    document.documentElement.style.setProperty("--simh", "0px");
    return;
  }
  const imp = s.impact || {};
  const c = (k) => (imp[k] || []).length;
  const nd = new Set(s.changes.map((x) => x.device)).size;
  b.innerHTML = `<b>Simulated</b><span>${n} change${n === 1 ? "" : "s"} on ${nd} device${nd === 1 ? "" : "s"} made in the console. Not a live alarm.</span>
    <span class="grow">${c("devices_lost")} devices cut off · ${c("hosts_lost")} hosts unreachable · ${c("links_lost")} links down${c("sites_lost") ? ` · ${c("sites_lost")} site offline` : ""}</span>
    <button type="button" class="btn small" data-simreport="1">Change report</button>`;
  b.classList.remove("hidden");
  document.body.classList.add("has-sim");
  document.documentElement.style.setProperty("--simh", b.offsetHeight + "px");
}
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-simreport]");
  if (b) openSimReport();
});

/* ---------------- top bar ---------------- */
function renderSummary() { SHELL.state(LIVE); }
/* search from any page: devices, hosts and sites by name or address */
(function globalSearch() {
  SHELL.slot().insertAdjacentHTML("beforeend", `<div class="tb-find" role="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input id="gq" type="search" autocomplete="off" spellcheck="false" placeholder="Device, host, site or IP" aria-label="Search the network"><div id="gHits" class="tb-hits hidden"></div></div>`);
  const q = $("#gq"), box = $("#gHits");
  const find = () => {
    const t = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!t.length || !TOPO) { box.classList.add("hidden"); return; }
    const hit = (s) => t.every((w) => s.toLowerCase().includes(w));
    const rows = TOPO.sites.filter((s) => hit(s.name + " " + s.key)).map((s) => [`/3d/?site=${encodeURIComponent(s.key)}`, s.name, "Site", ""])
      .concat(TOPO.devices.filter((d) => hit(d.name + " " + (d.ip || ""))).map((d) => [`#/device/${encodeURIComponent(d.name)}`, d.name, siteName(d.site), d.ip || ""]))
      .concat(TOPO.hosts.filter((h) => hit(h.name + " " + (h.ip || ""))).map((h) => [`#/hosts/${encodeURIComponent(h.name)}`, h.name, siteName(h.site), h.ip || ""])).slice(0, 14);
    box.innerHTML = rows.map(([href, n, sub, ip], i) => `<a href="${href}" class="${i ? "" : "on"}"><b>${esc(n)}</b><span>${esc(sub)}</span><code>${esc(ip)}</code></a>`).join("")
      || `<p>Nothing matches. Try part of a name or an IP.</p>`;
    box.classList.remove("hidden");
  };
  q.addEventListener("input", find); q.addEventListener("focus", find);
  q.addEventListener("keydown", (e) => {
    const as = $$("a", box), i = as.findIndex((a) => a.classList.contains("on"));
    if (e.key === "Enter" && as[i]) { location.href = as[i].href; box.classList.add("hidden"); q.blur(); }
    else if (e.key === "Escape") { box.classList.add("hidden"); q.blur(); }
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && as.length) {
      e.preventDefault(); as[i].classList.remove("on");
      const n = as[(i + (e.key === "ArrowDown" ? 1 : as.length - 1)) % as.length]; n.classList.add("on"); n.scrollIntoView({ block: "nearest" });
    }
  });
  box.addEventListener("click", () => box.classList.add("hidden"));
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".tb-find")) box.classList.add("hidden"); });
  document.addEventListener("keydown", (e) => { if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); q.focus(); } });
})();
function renderBanner() {
  const b = $("#incBanner");
  if (!LIVE.incidents.length) { b.classList.add("hidden"); return; }
  b.classList.remove("hidden");
  b.innerHTML = LIVE.incidents.map((i) => {
    const pct = i.steps_total ? Math.round(100 * i.steps_done / i.steps_total) : 100;
    const done = i.steps_total && i.steps_verified === i.steps_total;
    return `<div class="row"><b>Incident</b> <span><b>${esc(i.device)}</b> is down at ${esc(siteName(i.site))}, ${esc(since(i.started))} ago.</span>
      <span>${i.steps_total ? `Cables moved ${i.steps_done}/${i.steps_total}, link up on ${i.steps_verified}` : "No cable to move"}</span>
      ${i.steps_total ? `<span class="progress"><i class="${done ? "done" : ""}" style="width:${pct}%"></i></span>` : ""}
      <a class="btn small" href="#/incident/${i.id}">Open cable plan</a></div>`;
  }).join("");
}

/* ---------------- router ---------------- */
window.addEventListener("hashchange", () => route());
function route(soft) {
  const h = location.hash.replace(/^#\/?/, "") || "map";
  const [r, ...rest] = h.split("/");
  const arg = decodeURIComponent(rest.join("/"));
  const prevRoute = ROUTE;
  ROUTE = r;
  SHELL.active({ incident: "incidents", device: "devices", map: "topology", password: "overview" }[r] || r);
  const v = $("#view");
  v.classList.toggle("full", r === "map");
  if (r !== "map") closeDrawer();
  if (r === "map") { if (prevRoute !== "map" || !$("#mapWrap")) renderMap(); else updateMap(); }
  else if (r === "problems") renderProblems(soft);
  else if (r === "incidents") renderIncidents();
  else if (r === "incident") renderIncident(+arg, soft);
  else if (r === "devices") renderDevices(soft);
  else if (r === "device") renderDevice(arg, soft);
  else if (r === "hosts") { if (arg && !soft) hostFilter.q = arg; renderHosts(soft); }
  else if (r === "settings") renderSettings();
}

/* ---------------- map: layout ---------------- */
const NODE_W = 112, NODE_H = 40, GAP = 14, PAD = 14, HEAD = 34;
const POS = {}, BOX = {};
let VB = null;

function rowsOf(site) {
  const devs = TOPO.devices.filter((d) => d.site === site.key);
  const rank = (d) => d.kind === "router" ? 0 : d.kind === "fw" ? 1 : /-U-SW/.test(d.name) ? 2 : 3;
  const rows = [[], [], [], []];
  devs.sort((a, b) => a.name.localeCompare(b.name)).forEach((d) => rows[rank(d)].push(d));
  return rows.filter((r) => r.length);
}
function layoutMap() {
  const cols = { left: { x: 30, y: 70 }, center: { x: 560, y: 70 }, right: { x: 1150, y: 70 } };
  const colW = { left: 460, center: 520, right: 460 };
  let alt = 0;
  for (const s of [...TOPO.sites].sort((a, b) => a.order - b.order)) {
    const col = s.kind === "radar" ? (alt++ % 2 ? "right" : "left") : "center";
    const rows = rowsOf(s);
    const maxRow = Math.max(1, ...rows.map((r) => r.length));
    const w = Math.max(colW[col] - 20, maxRow * (NODE_W + GAP) - GAP + 2 * PAD);
    const h = HEAD + rows.length * (NODE_H + GAP) - GAP + PAD + 6;
    const c = cols[col];
    BOX[s.key] = { x: c.x, y: c.y, w, h, col };
    rows.forEach((row, ri) => {
      const rowW = row.length * (NODE_W + GAP) - GAP;
      row.forEach((d, i) => {
        POS[d.name] = { x: c.x + (w - rowW) / 2 + i * (NODE_W + GAP), y: c.y + HEAD + ri * (NODE_H + GAP) };
      });
    });
    c.y += h + (s.kind === "radar" ? 18 : 30);
  }
  const H = Math.max(...Object.values(cols).map((c) => c.y)) + 20;
  VB = { x: 0, y: 0, w: 1640, h: H, full: { w: 1640, h: H }, fresh: true };
}
const center = (n) => ({ x: POS[n].x + NODE_W / 2, y: POS[n].y + NODE_H / 2 });

/* ---------------- map: draw ---------------- */
function renderMap() {
  const v = $("#view");
  v.innerHTML = `<div id="mapWrap"><svg id="mapSvg"></svg>
    <div class="map-tools no-print">
      <div class="tb-seg" role="group" aria-label="View"><a href="/3d/?view=network">3D</a><a href="#/map" aria-current="page">2D</a></div>
      <input id="mapSearch" placeholder="Find device or site…" list="devList">
      <datalist id="devList">${TOPO.devices.map((d) => `<option value="${esc(d.name)}">`).join("")}${TOPO.sites.map((s) => `<option value="${esc(s.name)}">`).join("")}</datalist>
      <label class="st" style="color:var(--text)"><input type="checkbox" id="showWan" checked> WAN links</label>
      <button class="btn small" id="fitBtn">Fit</button>
      ${DRILL ? `<button class="btn small danger" id="endDrill">End drill: ${esc(DRILL.device)}</button>` : ""}
    </div>
    <div class="legend">
      <div class="row"><svg><rect x="2" y="1" width="22" height="10" rx="2" fill="#fff" stroke="#17895a" stroke-width="2"/></svg> Up</div>
      <div class="row"><svg><rect x="2" y="1" width="22" height="10" rx="2" fill="#fce8e8" stroke="#cf2a30" stroke-width="2"/><line x1="4" y1="2" x2="22" y2="10" stroke="#cf2a30" stroke-width="2"/></svg> Down (root cause)</div>
      <div class="row"><svg><rect x="2" y="1" width="22" height="10" rx="2" fill="#f0f3f6" stroke="#6d7f90" stroke-width="2" stroke-dasharray="3 2"/></svg> Cut off by another failure</div>
      <div class="row"><svg><line x1="0" y1="6" x2="26" y2="6" stroke="#cf2a30" stroke-width="2" stroke-dasharray="5 3"/></svg> Link down</div>
      <div class="row"><svg><line x1="0" y1="6" x2="26" y2="6" stroke="#d98a06" stroke-width="2.4" stroke-dasharray="3 4"/></svg> Cable to move (plan)</div>
      <div class="row"><svg><line x1="0" y1="6" x2="26" y2="6" stroke="#17895a" stroke-width="2.4"/></svg> Moved, link up</div>
    </div></div>`;
  const svg = $("#mapSvg");
  let html = "";
  for (const s of TOPO.sites) {
    const b = BOX[s.key]; if (!b) continue;
    html += `<g class="site" data-site="${esc(s.key)}"><rect class="site-box ${s.kind === "dc" || s.kind === "cc" ? "dc" : ""}" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10"/>
      <text class="site-title" x="${b.x + 12}" y="${b.y + 20}">${esc(s.name)}</text>
      <text class="site-sub" data-sub="${esc(s.key)}" x="${b.x + b.w - 12}" y="${b.y + 20}" text-anchor="end"></text></g>`;
  }
  html += `<g id="links">`;
  TOPO.links.forEach((L, i) => {
    if (!POS[L.a] || !POS[L.b]) return;
    const wan = DEV[L.a].site !== DEV[L.b].site;
    html += `<path class="lnk ${wan ? "wan" : ""}" data-i="${i}" d="${linkPath(L.a, L.b, wan)}"/>`;
  });
  html += `</g><g id="planLayer"></g><g id="devs">`;
  for (const d of TOPO.devices) {
    const p = POS[d.name]; if (!p) continue;
    html += `<g class="dev" data-dev="${esc(d.name)}" transform="translate(${p.x},${p.y})" tabindex="0" role="button" aria-label="${esc(d.name)}">
      <rect width="${NODE_W}" height="${NODE_H}" rx="6"/>
      <text x="8" y="16">${esc(shortName(d.name))}</text>
      <text class="sub" x="8" y="31" data-metric="1"></text>
      <text class="kind" x="${NODE_W - 7}" y="13" text-anchor="end">${d.kind === "fw" ? "FW" : d.kind === "router" ? "RTR" : "SW"}</text>
      <g class="xm hidden"><line class="xmark" x1="4" y1="4" x2="${NODE_W - 4}" y2="${NODE_H - 4}"/><line class="xmark" x1="${NODE_W - 4}" y1="4" x2="4" y2="${NODE_H - 4}"/></g>
      <path class="warnb hidden" d="M ${NODE_W - 18} ${NODE_H - 5} l 6 -11 l 6 11 z"/></g>`;
  }
  html += `</g>`;
  svg.innerHTML = html;
  if (VB.fresh) { fitWidth(); VB.fresh = false; }
  setViewBox();
  wireMap();
  updateMap();
}
function linkPath(a, b, wan) {
  const A = center(a), B = center(b);
  if (!wan) return `M ${A.x} ${A.y} L ${B.x} ${B.y}`;
  const mx = (A.x + B.x) / 2;
  return `M ${A.x} ${A.y} C ${mx} ${A.y}, ${mx} ${B.y}, ${B.x} ${B.y}`;
}
function fitWidth() {
  const r = $("#mapSvg").getBoundingClientRect();
  VB.x = 0; VB.y = -22; VB.w = VB.full.w; VB.h = VB.full.w * (r.height / Math.max(r.width, 1)); // room for the tools above the first row
}
function setViewBox() { const s = $("#mapSvg"); if (s) s.setAttribute("viewBox", `${VB.x} ${VB.y} ${VB.w} ${VB.h}`); }
function fit() { VB.x = 0; VB.y = 0; VB.w = VB.full.w; VB.h = VB.full.h; setViewBox(); }

function wireMap() {
  const wrap = $("#mapWrap"), svg = $("#mapSvg");
  let drag = null;
  wrap.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const scale = Math.max(r.width / VB.w, r.height / VB.h) ? Math.min(r.width / VB.w, r.height / VB.h) : 1;
    const mx = VB.x + (e.clientX - r.left - (r.width - VB.w * scale) / 2) / scale;
    const my = VB.y + (e.clientY - r.top - (r.height - VB.h * scale) / 2) / scale;
    const k = e.deltaY > 0 ? 1.15 : 1 / 1.15;
    const nw = Math.min(Math.max(VB.w * k, 300), VB.full.w * 2.5);
    const f = nw / VB.w;
    VB.x = mx - (mx - VB.x) * f; VB.y = my - (my - VB.y) * f; VB.w = nw; VB.h *= f;
    setViewBox();
  }, { passive: false });
  wrap.addEventListener("mousedown", (e) => {
    if (e.target.closest(".dev, .map-tools, .legend")) return;
    drag = { x: e.clientX, y: e.clientY, vx: VB.x, vy: VB.y }; wrap.classList.add("drag");
  });
  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const r = svg.getBoundingClientRect();
    const scale = Math.min(r.width / VB.w, r.height / VB.h);
    VB.x = drag.vx - (e.clientX - drag.x) / scale; VB.y = drag.vy - (e.clientY - drag.y) / scale; setViewBox();
  });
  window.addEventListener("mouseup", () => { drag = null; wrap.classList.remove("drag"); });
  svg.addEventListener("click", (e) => {
    const g = e.target.closest(".dev"); if (g) { openDevice(g.dataset.dev); return; }
    const s = e.target.closest(".site"); if (s) openSite(s.dataset.site);
  });
  svg.addEventListener("keydown", (e) => { const g = e.target.closest(".dev"); if (g && e.key === "Enter") openDevice(g.dataset.dev); });
  $("#fitBtn").onclick = fit;
  $("#showWan").onchange = updateMap;
  if ($("#endDrill")) $("#endDrill").onclick = () => { DRILL = null; renderMap(); };
  $("#mapSearch").addEventListener("change", (e) => {
    const q = e.target.value.trim().toLowerCase();
    const d = TOPO.devices.find((x) => x.name.toLowerCase() === q) || TOPO.devices.find((x) => x.name.toLowerCase().includes(q));
    const s = TOPO.sites.find((x) => x.name.toLowerCase() === q || x.key.toLowerCase() === q);
    const target = s ? BOX[s.key] : d ? { x: POS[d.name].x - 200, y: POS[d.name].y - 150, w: 520, h: 360 } : null;
    if (!target) return toast("Nothing found");
    VB.x = target.x - 40; VB.y = target.y - 40; VB.w = Math.max(target.w + 80, 520); VB.h = VB.w * 0.62; setViewBox();
    if (d) openDevice(d.name);
  });
}

/* ---------------- map: live update ---------------- */
function devStatus(name) {
  if (DRILL && (DRILL.device === name)) return "down";
  if (DRILL && DRILL.isolated_now.includes(name)) return "unreachable";
  const s = SIM();
  if (s && (s.devices || []).includes(name)) return "unreachable";
  return (LIVE.devices[name] || {}).status || "unknown";
}
function linkState(L) {
  const s = SIM();
  if (s && s.link_states) {
    const st = s.link_states[simLinkKey(L)];
    if (st) return st;
  }
  const sa = devStatus(L.a), sb = devStatus(L.b);
  if (["down", "unreachable"].includes(sa) || ["down", "unreachable"].includes(sb)) return "down";
  const pa = ((LIVE.devices[L.a] || {}).ports || {})[L.ap], pb = ((LIVE.devices[L.b] || {}).ports || {})[L.bp];
  if ((pa && pa.oper === "down") || (pb && pb.oper === "down")) return "down";
  if ((pa && pa.oper === "up") || (pb && pb.oper === "up")) return "up";
  return sa === "up" && sb === "up" ? "up" : "";
}
function activePlans() {
  const plans = LIVE.incidents.map((i) => ({ plan: i.plan, steps: i.steps }));
  if (DRILL) plans.push({ plan: DRILL, steps: DRILL.steps.map(() => ({ state: "pending" })) });
  return plans;
}
function updateMap() {
  if (!$("#mapSvg") || !LIVE) return;
  const showWan = $("#showWan") ? $("#showWan").checked : true;
  const probDev = new Set(LIVE.problems.filter((p) => !p.suppressed_by && !p.key.startsWith("dev_down")).map((p) => p.obj.split("|")[0]));
  const targets = new Set();
  activePlans().forEach(({ plan }) => plan.steps.forEach((s) => targets.add(s.to_dev)));
  $$("#devs .dev").forEach((g) => {
    const n = g.dataset.dev, d = LIVE.devices[n] || {}, st = devStatus(n);
    const isSim = !!(SIM() && (SIM().devices || []).includes(n));
    g.setAttribute("class", `dev ${st}${d.maintenance ? " maint" : ""}${SELECTED === n ? " sel" : ""}${targets.has(n) && st === "up" ? " target" : ""}${isSim ? " sim" : ""}${ZBX.level(n) >= 3 ? " risk" : ""}`);
    $(".xm", g).classList.toggle("hidden", st !== "down");
    $(".warnb", g).classList.toggle("hidden", !((st === "up" && probDev.has(n)) || ZBX.level(n)));
    const m = $("[data-metric]", g);
    m.textContent = st === "down" ? `DOWN ${since(d.last_seen) ? since(d.last_seen) : ""}`.trim()
      : st === "unreachable" ? (isSim ? "sim · cut off" : `behind ${shortName(d.cause || (DRILL && DRILL.device) || "")}`)
      : st === "unmonitored" ? "no IP / off" : d.rtt != null ? `${d.rtt} ms${d.cpu != null ? ` · ${Math.round(d.cpu)}% cpu` : ""}` : (d.ip || "");
  });
  $$("#links .lnk").forEach((p) => {
    const L = TOPO.links[+p.dataset.i];
    const wan = p.classList.contains("wan");
    const st = linkState(L);
    const sel = SELECTED && (L.a === SELECTED || L.b === SELECTED);
    p.setAttribute("class", `lnk ${wan ? "wan" : ""} ${st}${sel ? " hi" : ""}${wan && !showWan && !sel && st !== "down" ? " dim" : ""}`);
  });
  // site badges: host counts and down sites
  for (const s of TOPO.sites) {
    const hs = TOPO.hosts.filter((h) => h.site === s.key);
    const sim = SIM();
    const down = hs.filter((h) => (LIVE.hosts[h.key] || {}).status === "down" || (sim && (sim.hosts || []).includes(h.key))).length;
    const t = $(`[data-sub="${CSS.escape(s.key)}"]`);
    if (t) t.textContent = `${hs.length} hosts${down ? ` · ${down} down` : ""}`;
    const box = $(`.site[data-site="${CSS.escape(s.key)}"] rect`);
    const devs = TOPO.devices.filter((d) => d.site === s.key && devStatus(d.name) !== "unmonitored");
    if (box) box.classList.toggle("down", devs.length > 0 && devs.every((d) => ["down", "unreachable"].includes(devStatus(d.name))));
  }
  // cable plan overlay
  let html = "";
  activePlans().forEach(({ plan, steps }) => {
    plan.steps.forEach((s, i) => {
      const ok = (steps[i] || {}).state === "verified";
      if (!POS[s.to_dev]) return;
      const A = center(s.to_dev);
      if (POS[s.peer]) {
        const B = center(s.peer);
        const off = (i % 5) * 6 - 12;
        html += `<path class="lnk plan ${ok ? "ok" : ""}" d="M ${A.x} ${A.y + off} Q ${(A.x + B.x) / 2 + 40} ${(A.y + B.y) / 2 + off}, ${B.x} ${B.y}"/>`;
      }
    });
    const per = {};
    plan.steps.forEach((s, i) => (per[s.to_dev] = per[s.to_dev] || []).push(i));
    for (const [dev, idx] of Object.entries(per)) {
      if (!POS[dev]) continue;
      const okAll = idx.every((i) => (steps[i] || {}).state === "verified");
      const x = POS[dev].x + NODE_W - 4, y = POS[dev].y - 4;
      html += `<circle class="plan-badge ${okAll ? "ok" : ""}" cx="${x}" cy="${y}" r="10"/><text class="plan-num" x="${x}" y="${y + 3.5}" text-anchor="middle">${idx.length}</text>`;
    }
  });
  $("#planLayer").innerHTML = html;
}

/* ---------------- drawer: device & site ---------------- */
function closeDrawer() { $("#drawer").classList.add("hidden"); SELECTED = null; if (ROUTE === "map") updateMap(); }
function openDevice(name, refresh) {
  const d = DEV[name]; if (!d) return;
  SELECTED = name;
  const L = LIVE.devices[name] || {};
  const st = devStatus(name);
  const rows = d.ports.map((p) => {
    const lp = (L.ports || {})[p.p];
    const os = lp ? lp.oper : "";
    const idle = p.st !== "Active" && os !== "up";
    return `<tr><td class="mono">${esc(p.p)}</td><td>${esc(p.st || "")}</td><td>${esc(p.dst || p.role || "")}<div class="muted">${esc(p.dp || "")}${p.label ? " · " + esc(p.label) : ""}</div></td>
      <td>${!lp ? '<span class="muted">—</span>' : idle ? '<span class="muted">no link</span>' : p.st === "Backup" ? dot("moved").replace("moved<", "in use<") : dot(os === "up" ? "up" : "down")}${lp && lp.admin === "down" ? ' <span class="muted">shut</span>' : ""}</td>
      <td class="muted">${lp && lp.in_bps != null ? fmtBps(lp.in_bps) + " / " + fmtBps(lp.out_bps) : ""}</td></tr>`;
  }).join("");
  const dr = $("#drawer");
  dr.innerHTML = `<button class="btn small ghost close" id="drClose">Close</button>
    <h2>${esc(name)}</h2><div class="muted">${esc(siteName(d.site))} · ${esc(d.model || d.kind)}</div>
    <p>${dot(st)} ${L.cause ? `<span class="muted">cut off by ${esc(L.cause)}</span>` : ""} ${L.maintenance ? '<span class="tag">maintenance</span>' : ""}</p>
    <div class="kv">
      <div>IP</div><div class="mono">${esc(L.ip || "not set")}</div>
      <div>Latency / loss</div><div>${L.rtt != null ? L.rtt + " ms" : "—"} / ${L.loss != null ? L.loss + "%" : "—"}</div>
      <div>CPU / memory</div><div>${L.cpu != null ? Math.round(L.cpu) + "%" : "—"} / ${L.mem != null ? Math.round(L.mem) + "%" : "—"}</div>
      <div>Uptime</div><div>${L.uptime != null ? fmtDur(L.uptime) : "—"}</div>
      <div>SNMP</div><div>${ME.demo ? "demo data" : L.snmp ? (L.snmp_ok ? `v${esc(L.snmp)} OK · ${L.ports_matched || 0} ports matched` : `v${esc(L.snmp)} <span class="err">${esc(L.snmp_error || "no data")}</span>`) : '<span class="muted">not set</span>'}</div>
      ${d.stack ? `<div>Stack</div><div>${esc(d.stack)}</div>` : ""}${d.ha_peer ? `<div>HA peer</div><div>${esc(d.ha_peer)}${L.ha_sync === false ? ' <span class="err">out of sync</span>' : ""}</div>` : ""}
    </div>
    <div class="form-row" style="margin-top:12px">
      <a class="btn small" href="#/device/${encodeURIComponent(name)}">Details & graphs</a>
      <button class="btn small" id="drDrill">Failure drill</button>
      ${ME.demo && isAdmin() ? (st === "down" ? `<button class="btn small ok" id="drRestore">Restore (demo)</button>` : `<button class="btn small danger" id="drFail">Simulate failure (demo)</button>`) : ""}
    </div>
    <h3 style="margin:14px 0 6px;font-size:14px">Ports</h3>
    <table class="ports"><tr><th>Port</th><th>Map</th><th>Connects to</th><th>Link</th><th>In / Out</th></tr>${rows}</table>`;
  dr.classList.remove("hidden");
  $("#drClose").onclick = closeDrawer;
  $("#drDrill").onclick = () => drill(name);
  if ($("#drFail")) $("#drFail").onclick = async () => { await api(`/api/demo/fail/${encodeURIComponent(name)}`, { method: "POST" }); toast(`${name} will be seen as down after 3 missed pings`); };
  if ($("#drRestore")) $("#drRestore").onclick = async () => { await api(`/api/demo/restore/${encodeURIComponent(name)}`, { method: "POST" }); toast("Restored"); };
  if (!refresh && ROUTE === "map") updateMap();
}
function openSite(key) {
  const hs = TOPO.hosts.filter((h) => h.site === key);
  SELECTED = null;
  const dr = $("#drawer");
  dr.innerHTML = `<button class="btn small ghost close" id="drClose">Close</button><h2>${esc(siteName(key))}</h2>
    <table class="ports"><tr><th>Host</th><th>IP</th><th>Status</th><th>On</th></tr>${hs.map((h) => {
      const s = LIVE.hosts[h.key] || {};
      return `<tr><td>${riskMark(h.key)}${esc(h.name)}<div class="muted">${esc(h.role || "")}</div></td><td class="mono">${esc(h.ip || "")}</td><td>${dot(s.status)}</td><td class="muted">${h.conns.map((c) => esc(shortName(c.dev) + " " + c.port)).join("<br>")}</td></tr>`;
    }).join("")}</table>`;
  dr.classList.remove("hidden");
  $("#drClose").onclick = closeDrawer;
}

/* ---------------- plan rendering (incident & drill) ---------------- */
function planTable(plan, steps, incId) {
  if (!plan.steps.length) return `<p class="muted">No cable to move for this device.</p>`;
  return `<table><tr><th>#</th><th>Cable</th><th>Unplug from</th><th></th><th>Plug into</th><th>Goes to</th><th>State</th>${incId ? '<th class="no-print"></th>' : ""}</tr>` +
    plan.steps.map((s, i) => {
      const x = (steps && steps[i]) || { state: "pending" };
      return `<tr class="plan-step ${esc(x.state)}"><td>${i + 1}</td>
        <td><span class="cable">${esc(s.label || "—")}</span>${s.knc ? `<div class="muted">KNC ${esc(s.knc)}</div>` : ""}</td>
        <td class="mono">${esc(s.from_dev)}<br><b>${esc(s.from_port)}</b></td><td class="arrow">→</td>
        <td class="mono">${esc(s.to_dev)}<br><b>${esc(s.to_port)}</b></td>
        <td>${esc(s.peer)} <span class="mono muted">${esc(s.peer_port || "")}</span>${s.far_new ? `<div class="err">Far end moves to ${esc(s.far_new)}</div>` : ""}${s.note ? `<div class="muted">${esc(s.note)}</div>` : ""}<div class="muted">${esc(s.role || "")}${s.vlan ? " · VLAN " + esc(s.vlan) : ""}</div></td>
        <td><span class="badge ${esc(x.state)}">${x.state === "verified" ? "Link up" : x.state === "moved" ? "Moved, waiting for link" : "To do"}</span>${x.by ? `<div class="muted">${esc(x.by)}</div>` : ""}</td>
        ${incId ? `<td class="no-print">${x.state === "pending" ? `<button class="btn small ok" data-step="${i}" data-to="moved">Mark moved</button>` : x.state === "moved" ? `<button class="btn small ghost" data-step="${i}" data-to="pending">Undo</button>` : ""}</td>` : ""}</tr>`;
    }).join("") + `</table>`;
}
function impactHtml(plan) {
  const list = (a) => a.length ? a.map((n) => esc(n)).join(", ") : '<span class="muted">none</span>';
  return `<div class="kv">
    <div>Cut off now</div><div>${list(plan.isolated_now)}</div>
    <div>Still cut off after the plan</div><div>${list(plan.isolated_after)}</div>
    <div>Hosts down now</div><div>${plan.hosts_down_now.length} ${plan.hosts_down_now.length ? `<details><summary class="muted">show</summary>${list(plan.hosts_down_now)}</details>` : ""}</div>
    <div>Hosts down after the plan</div><div>${plan.hosts_down_after.length} ${plan.hosts_down_after.length ? `<details><summary class="muted">show</summary>${list(plan.hosts_down_after)}</details>` : ""}</div>
  </div>${plan.notes.map((n) => `<p>${esc(n)}</p>`).join("")}`;
}
function noSpareHtml(plan) {
  return `${plan.no_spare.length ? `<h3 style="font-size:14px">No backup port (stays down until the device is back)</h3><table><tr><th>Port</th><th>Goes to</th><th>Cable</th></tr>${plan.no_spare.map((x) => `<tr><td class="mono">${esc(x.port)}</td><td>${esc(x.peer)} <span class="mono muted">${esc(x.peer_port || "")}</span></td><td>${esc(x.label || "")}</td></tr>`).join("")}</table>` : ""}`;
}
async function drill(name) {
  const plan = await api(`/api/plan/${encodeURIComponent(name)}`);
  modal(`<h2>Failure drill: ${esc(name)}</h2><p class="muted">What happens if this device fails, and the cables that bring the rest back. Nothing is changed on the network.</p>
    ${impactHtml(plan)}<h3 style="font-size:14px">Cables to move (${plan.steps.length})</h3>${planTable(plan, null, null)}${noSpareHtml(plan)}
    <div class="form-row" style="margin-top:12px"><button class="btn primary" id="drillMap">Show on map</button>
    <a class="btn" href="/api/plan/${encodeURIComponent(name)}/text" target="_blank">Text version</a><button class="btn" id="mClose">Close</button></div>`, true);
  $("#drillMap").onclick = () => {
    DRILL = plan; closeModal(); location.hash = "#/map"; renderMap();
    const b = BOX[plan.site];
    if (b) { const r = $("#mapSvg").getBoundingClientRect(); VB.w = Math.max(b.w + 160, 700); VB.h = VB.w * r.height / r.width; VB.x = b.x - 80; VB.y = b.y - 90; setViewBox(); }
  };
}
function modal(html, wide) { $("#modalCard").style.width = wide ? "1000px" : ""; $("#modalCard").innerHTML = html; $("#modal").classList.remove("hidden"); const c = $("#mClose"); if (c) c.onclick = closeModal; }
function closeModal() { $("#modal").classList.add("hidden"); }
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeModal(); if (ROUTE === "map") closeDrawer(); } });

/* ---------------- problems ---------------- */
let probHistory = false;
async function renderProblems(soft) {
  const list = probHistory ? await api("/api/problems?active=0&limit=500") : LIVE.problems;
  const showSup = $("#showSup") ? $("#showSup").checked : false;
  const rows = list.filter((p) => showSup || !p.suppressed_by);
  const html = `<div class="page-h"><h2>${probHistory ? "Problem history" : "Active problems"}</h2>
    <label class="st"><input type="checkbox" id="showSup" ${showSup ? "checked" : ""}> Show suppressed (caused by another failure)</label><span class="grow"></span>
    <button class="btn small" id="histBtn">${probHistory ? "Active only" : "History"}</button></div>
    <table><tr><th>Severity</th><th>Problem</th><th>Site</th><th>Started</th><th>Duration</th><th>Ack</th></tr>
    ${rows.map((p) => `<tr class="${p.suppressed_by ? "supp" : ""}"><td><span class="sev ${esc(p.severity)}">${esc(p.severity)}</span></td>
      <td>${esc(p.title)}${p.suppressed_by ? `<div class="muted">Caused by ${esc(p.suppressed_by)}</div>` : ""}</td><td>${esc(siteName(p.site))}</td>
      <td>${esc(fmtTime(p.started))}</td><td>${p.ended ? fmtDur((new Date(p.ended) - new Date(p.started)) / 1000) : since(p.started)}</td>
      <td>${p.acked_by ? esc(p.acked_by) : p.ended ? "" : `<button class="btn small" data-ack="${p.id}">Ack</button>`}</td></tr>`).join("") || `<tr><td colspan="6" class="muted">No problems.</td></tr>`}</table>`;
  $("#view").innerHTML = html;
  $("#showSup").onchange = () => renderProblems();
  $("#histBtn").onclick = () => { probHistory = !probHistory; renderProblems(); };
  $$("[data-ack]").forEach((b) => (b.onclick = async () => { await api(`/api/problems/${b.dataset.ack}/ack`, { method: "POST" }); poll(true); }));
}

/* ---------------- incidents ---------------- */
async function renderIncidents() {
  const list = await api("/api/incidents");
  $("#view").innerHTML = `<div class="page-h"><h2>Incidents</h2><span class="muted">Opened when a switch, router or firewall goes down. Each has its cable plan.</span></div>
    <table><tr><th>#</th><th>Device</th><th>Site</th><th>Status</th><th>Started</th><th>Ended</th><th>Cables</th></tr>
    ${list.map((i) => `<tr><td><a href="#/incident/${i.id}">${i.id}</a></td><td><a href="#/incident/${i.id}">${esc(i.device)}</a></td><td>${esc(siteName(i.site))}</td>
      <td>${i.status === "open" ? '<span class="sev Disaster">open</span>' : esc(i.status)}</td><td>${esc(fmtTime(i.started))}</td><td>${esc(fmtTime(i.ended))}</td>
      <td>${i.steps_done}/${i.steps_total} moved, ${i.steps_verified} link up</td></tr>`).join("") || `<tr><td colspan="7" class="muted">No incidents yet.</td></tr>`}</table>`;
}
async function renderIncident(id, soft) {
  const i = await api(`/api/incidents/${id}`);
  if (soft && document.activeElement && document.activeElement.id === "noteText") return;
  const v = $("#view");
  v.innerHTML = `<div class="page-h"><a href="#/incidents" class="no-print">← Incidents</a><h2>Incident ${i.id}: ${esc(i.device)} down</h2>
      ${i.status === "open" ? '<span class="sev Disaster">open</span>' : `<span class="badge verified">${esc(i.status)}</span>`}<span class="grow"></span>
      <button class="btn small no-print" onclick="window.print()">Print / PDF</button>
      ${isAdmin() && i.status !== "closed" ? '<button class="btn small no-print" id="closeInc">Close incident</button>' : ""}</div>
    <div class="card"><div class="kv"><div>Site</div><div>${esc(siteName(i.site))}</div><div>Started</div><div>${esc(fmtTime(i.started))} (${esc(since(i.started))} ago)</div>
      ${i.ended ? `<div>Device back</div><div>${esc(fmtTime(i.ended))}</div>` : ""}</div></div>
    <div class="card"><h3>Cables to move (${i.plan.steps.length})</h3>
      <p class="muted no-print">Move each cable, then press Mark moved. The step turns green by itself when the switch reports link up on the new port.</p>
      ${planTable(i.plan, i.steps, i.status === "open" ? i.id : null)}</div>
    <div class="card"><h3>Impact</h3>${impactHtml(i.plan)}${noSpareHtml(i.plan)}</div>
    <div class="card"><h3>Log</h3><div class="log">${i.log.slice().reverse().map((x) => `<div><span class="muted">${esc(fmtTime(x.ts))}</span> ${esc(x.text)}</div>`).join("")}</div>
      <form id="noteForm" class="form-row no-print" style="margin-top:8px"><input id="noteText" placeholder="Add a note…" style="flex:1"><button class="btn small">Add</button></form></div>`;
  $$("[data-step]").forEach((b) => (b.onclick = async () => {
    await api(`/api/incidents/${i.id}/steps/${b.dataset.step}`, { method: "POST", body: { state: b.dataset.to } });
    await poll(true); renderIncident(id);
  }));
  $("#noteForm").onsubmit = async (e) => { e.preventDefault(); const t = $("#noteText").value.trim(); if (!t) return; await api(`/api/incidents/${i.id}/note`, { method: "POST", body: { text: t } }); renderIncident(id); };
  if ($("#closeInc")) $("#closeInc").onclick = async () => { await api(`/api/incidents/${i.id}/close`, { method: "POST" }); poll(true); renderIncident(id); };
}

/* ---------------- devices ---------------- */
const devFilter = { q: "", site: "", kind: "", status: "" };
async function renderDevices(soft) {
  if (soft && $("#devTable")) { fillDevTable(); return; }
  const list = await api("/api/devices");
  renderDevices.list = list;
  $("#view").innerHTML = `<div class="page-h"><h2>Devices</h2>
    <input id="fq" placeholder="Search" value="${esc(devFilter.q)}">
    <select id="fsite"><option value="">All sites</option>${TOPO.sites.map((s) => `<option value="${esc(s.key)}">${esc(s.name)}</option>`).join("")}</select>
    <select id="fkind"><option value="">All types</option><option value="router">Routers</option><option value="switch">Switches</option><option value="fw">Firewalls</option></select>
    <select id="fstatus"><option value="">Any status</option><option>up</option><option>down</option><option>unreachable</option><option>unknown</option><option>unmonitored</option></select>
    <span class="grow"></span>${isAdmin() ? '<button class="btn" id="bulkBtn">SNMP settings for selected…</button>' : ""}</div>
    <table id="devTable"></table>`;
  $("#fsite").value = devFilter.site; $("#fkind").value = devFilter.kind; $("#fstatus").value = devFilter.status;
  ["fq", "fsite", "fkind", "fstatus"].forEach((id) => ($("#" + id).oninput = () => {
    devFilter.q = $("#fq").value; devFilter.site = $("#fsite").value; devFilter.kind = $("#fkind").value; devFilter.status = $("#fstatus").value; fillDevTable();
  }));
  if ($("#bulkBtn")) $("#bulkBtn").onclick = bulkSnmp;
  fillDevTable();
}
function fillDevTable() {
  const t = $("#devTable"); if (!t) return;
  const checked = new Set($$("[data-sel]:checked").map((c) => c.dataset.sel));
  const rows = (renderDevices.list || []).filter((d) => {
    const L = LIVE.devices[d.name] || {};
    return (!devFilter.q || d.name.toLowerCase().includes(devFilter.q.toLowerCase()) || (L.ip || "").includes(devFilter.q))
      && (!devFilter.site || d.site === devFilter.site) && (!devFilter.kind || d.kind === devFilter.kind) && (!devFilter.status || L.status === devFilter.status);
  });
  t.innerHTML = `<tr><th><input type="checkbox" id="selAll" aria-label="Select all"></th><th>Device</th><th>Site</th><th>Type</th><th>IP</th><th>Status</th><th>Latency</th><th>CPU</th><th>Mem</th><th>Uptime</th><th>SNMP</th></tr>` +
    rows.map((d) => {
      const L = LIVE.devices[d.name] || {};
      return `<tr><td><input type="checkbox" data-sel="${esc(d.name)}" ${checked.has(d.name) ? "checked" : ""}></td><td>${riskMark(d.name)}<a href="#/device/${encodeURIComponent(d.name)}">${esc(d.name)}</a>${L.maintenance ? ' <span class="tag">maint</span>' : ""}</td>
        <td>${esc(d.site_name)}</td><td>${esc(d.kind)}</td><td class="mono">${esc(L.ip || "")}</td><td>${dot(L.status)}</td>
        <td>${L.rtt != null ? L.rtt + " ms" : ""}</td><td>${L.cpu != null ? Math.round(L.cpu) + "%" : ""}</td><td>${L.mem != null ? Math.round(L.mem) + "%" : ""}</td>
        <td>${L.uptime != null ? fmtDur(L.uptime) : ""}</td><td>${L.snmp ? (L.snmp_ok ? "v" + esc(L.snmp) + " ✓" : `<span class="err">v${esc(L.snmp)} ✗</span>`) : '<span class="muted">—</span>'}</td></tr>`;
    }).join("");
  $("#selAll").onchange = (e) => $$("[data-sel]").forEach((c) => (c.checked = e.target.checked));
}
function snmpFields(c = {}) {
  return `<div class="form-row"><label>SNMP version<select name="snmp_version"><option value="">Off (ping only)</option><option value="2c">v2c</option><option value="3">v3</option></select></label>
    <label>Community (v2c)<input name="community" type="password" placeholder="${c.has_community ? "saved, leave empty to keep" : ""}" autocomplete="off"></label></div>
    <div class="form-row"><label>v3 user<input name="v3_user" value="${esc(c.v3_user || "")}"></label>
    <label>Level<select name="v3_level"><option>authPriv</option><option>authNoPriv</option><option>noAuthNoPriv</option></select></label></div>
    <div class="form-row"><label>Auth<select name="v3_auth_proto"><option>SHA</option><option>SHA256</option><option>MD5</option></select></label>
    <label>Auth key<input name="v3_auth_key" type="password" placeholder="${c.has_auth_key ? "saved, leave empty to keep" : ""}" autocomplete="off"></label></div>
    <div class="form-row"><label>Privacy<select name="v3_priv_proto"><option>AES</option><option>AES256</option><option>DES</option></select></label>
    <label>Privacy key<input name="v3_priv_key" type="password" placeholder="${c.has_priv_key ? "saved, leave empty to keep" : ""}" autocomplete="off"></label></div>`;
}
function setSnmpForm(form, c) {
  if (!c) return;
  for (const k of ["snmp_version", "v3_level", "v3_auth_proto", "v3_priv_proto"]) if (form.elements[k]) form.elements[k].value = c[k] || form.elements[k].value;
}
function bulkSnmp() {
  const names = $$("[data-sel]:checked").map((c) => c.dataset.sel);
  if (!names.length) return toast("Select devices first (use the filters, then the top checkbox).");
  modal(`<h2>SNMP for ${names.length} devices</h2><p class="muted">IP addresses are not changed here.</p><form id="bulkForm">${snmpFields()}
    <div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" id="mClose">Cancel</button></div></form>`);
  $("#bulkForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target)); body.names = names;
    await api("/api/devices/bulk-snmp", { method: "POST", body }); closeModal(); toast("Saved. Data comes in with the next SNMP poll."); renderDevices();
  };
}

async function renderDevice(name, soft) {
  if (soft && $("#devPage")) { const L = LIVE.devices[name] || {}; const s = $("#devLive"); if (s) s.innerHTML = devLiveHtml(name, L); return; }
  const list = await api("/api/devices");
  const d = list.find((x) => x.name === name);
  if (!d) { $("#view").innerHTML = "<p>Unknown device.</p>"; return; }
  const c = d.cfg || {};
  const T = DEV[name];
  $("#view").innerHTML = `<div id="devPage"><div class="page-h"><a href="#/devices">← Devices</a><h2>${esc(name)}</h2><span class="muted">${esc(d.site_name)} · ${esc(d.model || d.kind)}</span><span class="grow"></span>
      <button class="btn small" id="dDrill">Failure drill</button><a class="btn small" href="#/map" id="dMap">Show on map</a></div>
    <div class="grid2"><div class="card"><h3>Now</h3><div id="devLive">${devLiveHtml(name, d.live)}</div></div>
    <div class="card"><h3>Settings</h3>${isAdmin() ? `<form id="devForm">
      <div class="form-row"><label>Management IP<input name="ip" value="${esc(c.ip || "")}" class="mono"></label>
      <label class="st"><input type="checkbox" name="enabled" ${c.enabled ? "checked" : ""}> Monitor</label>
      <label class="st"><input type="checkbox" name="maintenance" ${c.maintenance ? "checked" : ""}> Maintenance (no alerts)</label></div>
      ${snmpFields(c)}<div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" id="testSnmp">Test SNMP</button></div>
      <div id="testOut"></div></form>` : `<div class="kv"><div>IP</div><div>${esc(c.ip || "")}</div><div>SNMP</div><div>${esc(c.snmp_version || "off")}</div></div>`}</div></div>
    <div class="grid2"><div class="card"><h3>Latency (ms), 24 h</h3><svg class="chart" id="chRtt"></svg></div>
      <div class="card"><h3>CPU and memory (%), 24 h</h3><svg class="chart" id="chCpu"></svg></div></div>
    <div class="card"><h3>Ports</h3><p class="muted">If a port is not matched, type the interface name the device reports (ifName) in Override.</p>
      <table class="ports" id="portTable"></table><div id="portChart"></div></div></div>`;
  if (isAdmin()) {
    const f = $("#devForm"); setSnmpForm(f, c);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(f));
      body.enabled = f.elements.enabled.checked; body.maintenance = f.elements.maintenance.checked;
      body.port_overrides = Object.fromEntries($$("[data-ovr]").map((i) => [i.dataset.ovr, i.value.trim()]));
      await api(`/api/devices/${encodeURIComponent(name)}`, { method: "PUT", body }); toast("Saved");
    };
    $("#testSnmp").onclick = async () => {
      $("#testOut").innerHTML = '<p class="muted">Testing…</p>';
      try {
        const r = await api(`/api/devices/${encodeURIComponent(name)}/test-snmp`, { method: "POST" });
        $("#testOut").innerHTML = r.ok ? `<p>✓ ${esc(r.sysName || "")} <span class="muted">${esc((r.sysDescr || "").slice(0, 90))}</span><br>${r.interfaces} interfaces, ${r.matched} ports matched.${r.unmatched.length ? ` Not matched: ${esc(r.unmatched.join(", "))}` : ""}</p>`
          : `<p class="err">${esc(r.error)}</p>`;
        renderDevice.ifNames = r.if_names || []; fillPorts(name, c);
      } catch (err) { $("#testOut").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
    };
  }
  $("#dDrill").onclick = () => drill(name);
  $("#dMap").onclick = () => setTimeout(() => { const s = $("#mapSearch"); if (s) { s.value = name; s.dispatchEvent(new Event("change")); } }, 50);
  fillPorts(name, c);
  chart($("#chRtt"), [`${name}`], ["rtt"]);
  chart($("#chCpu"), [name, name], ["cpu", "mem"]);
}
function devLiveHtml(name, L) {
  L = L || {};
  return `<div class="kv"><div>Status</div><div>${dot(L.status)} ${L.cause ? `<span class="muted">cut off by ${esc(L.cause)}</span>` : ""}</div>
    <div>Latency / loss</div><div>${L.rtt != null ? L.rtt + " ms" : "—"} / ${L.loss != null ? L.loss + "%" : "—"}</div>
    <div>CPU / memory</div><div>${L.cpu != null ? Math.round(L.cpu) + "%" : "—"} / ${L.mem != null ? Math.round(L.mem) + "%" : "—"}</div>
    <div>Uptime</div><div>${L.uptime != null ? fmtDur(L.uptime) : "—"}</div><div>sysName</div><div>${esc(L.sysname || "—")}</div>
    <div>Last seen</div><div>${esc(fmtTime(L.last_seen))}</div><div>SNMP</div><div>${ME.demo ? "demo data" : L.snmp ? (L.snmp_ok ? "OK" : `<span class="err">${esc(L.snmp_error || "no data")}</span>`) : "off"}</div></div>`;
}
function fillPorts(name, c) {
  const T = DEV[name], L = LIVE.devices[name] || {};
  const dl = (renderDevice.ifNames || []).map((n) => `<option value="${esc(n)}">`).join("");
  $("#portTable").innerHTML = `<tr><th>Port</th><th>Map status</th><th>Connects to</th><th>Cable</th><th>Interface</th><th>Link</th><th>In / Out</th><th>Util</th>${isAdmin() ? "<th>Override</th>" : ""}</tr>` +
    T.ports.map((p) => {
      const lp = (L.ports || {})[p.p];
      return `<tr><td class="mono"><a href="#" data-pchart="${esc(p.p)}">${esc(p.p)}</a></td><td>${esc(p.st || "")}</td><td>${esc(p.dst || p.role || "")} <span class="mono muted">${esc(p.dp || "")}</span></td>
        <td>${esc(p.label || "")}${p.knc ? `<div class="muted">KNC ${esc(p.knc)}</div>` : ""}</td><td class="mono muted">${esc(lp ? lp.ifName : "not matched")}</td>
        <td>${!lp ? "" : p.st !== "Active" && lp.oper !== "up" ? '<span class="muted">no link</span>' : dot(lp.oper === "up" ? "up" : "down") + (lp.admin === "down" ? " shut" : "")}</td>
        <td>${lp && lp.in_bps != null ? fmtBps(lp.in_bps) + " / " + fmtBps(lp.out_bps) : ""}</td><td>${lp && lp.util != null ? lp.util + "%" : ""}</td>
        ${isAdmin() ? `<td><input class="mono" style="width:150px" list="ifl" data-ovr="${esc(p.p)}" value="${esc((c.port_overrides || {})[p.p] || "")}"></td>` : ""}</tr>`;
    }).join("") + `<datalist id="ifl">${dl}</datalist>`;
  $$("[data-pchart]").forEach((a) => (a.onclick = (e) => {
    e.preventDefault();
    $("#portChart").innerHTML = `<h3 style="font-size:14px;margin-top:12px">${esc(a.dataset.pchart)} traffic, 24 h (blue in, orange out)</h3><svg class="chart" id="chPort"></svg>`;
    const o = `${name}|${a.dataset.pchart}`; chart($("#chPort"), [o, o], ["in_bps", "out_bps"], fmtBps);
  }));
}
async function chart(svg, objs, metrics, fmt = (v) => (Math.round(v * 10) / 10).toString()) {
  const series = await Promise.all(objs.map((o, i) => api(`/api/history?obj=${encodeURIComponent(o)}&metric=${metrics[i]}&hours=24`)));
  const W = svg.clientWidth || 500, H = 150, L = 46, B = 18;
  const pts = series.map((s) => s.points.map((p) => [new Date(p[0]).getTime(), p[1]]));
  const all = pts.flat();
  if (!all.length) { svg.innerHTML = `<text x="12" y="24">No data yet</text>`; return; }
  const t0 = Math.min(...all.map((p) => p[0])), t1 = Math.max(...all.map((p) => p[0])) || t0 + 1;
  const vmax = Math.max(1, ...all.map((p) => p[1])) * 1.1;
  const x = (t) => L + (W - L - 8) * (t - t0) / Math.max(1, t1 - t0), y = (v) => H - B - (H - B - 8) * v / vmax;
  let h = `<line x1="${L}" y1="${H - B}" x2="${W - 8}" y2="${H - B}"/><text x="4" y="14">${esc(fmt(vmax))}</text><text x="4" y="${H - B}">0</text>
    <text x="${L}" y="${H - 4}">${new Date(t0).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</text><text x="${W - 50}" y="${H - 4}">${new Date(t1).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</text>`;
  pts.forEach((p, i) => { if (p.length) h += `<path class="${i ? "l2" : "l"}" d="M ${p.map((q) => `${x(q[0]).toFixed(1)} ${y(q[1]).toFixed(1)}`).join(" L ")}"/>`; });
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.innerHTML = h;
}

/* ---------------- hosts ---------------- */
const hostFilter = { q: "", site: "", status: "" };
async function renderHosts(soft) {
  if (!renderHosts.list || !soft) renderHosts.list = await api("/api/hosts");
  if (soft && $("#hostTable")) { fillHosts(); return; }
  $("#view").innerHTML = `<div class="page-h"><h2>Hosts</h2><span class="muted">Servers, workstations and other devices from the IP list, checked with ping.</span>
    <input id="hq" placeholder="Search" value="${esc(hostFilter.q)}"><select id="hsite"><option value="">All sites</option>${TOPO.sites.map((s) => `<option value="${esc(s.key)}">${esc(s.name)}</option>`).join("")}</select>
    <select id="hst"><option value="">Any status</option><option>up</option><option>down</option><option>unmonitored</option></select><span class="grow"></span>
    ${isAdmin() ? '<button class="btn small" id="pingOn">Ping on for site</button><button class="btn small" id="pingOff">Ping off for site</button>' : ""}</div><table id="hostTable"></table>`;
  $("#hsite").value = hostFilter.site; $("#hst").value = hostFilter.status;
  ["hq", "hsite", "hst"].forEach((id) => ($("#" + id).oninput = () => { hostFilter.q = $("#hq").value; hostFilter.site = $("#hsite").value; hostFilter.status = $("#hst").value; fillHosts(); }));
  const sitePing = async (on) => {
    if (!hostFilter.site) return toast("Pick a site first");
    await api("/api/hosts/ping", { method: "POST", body: { site: hostFilter.site, ping: on } }); renderHosts();
  };
  if ($("#pingOn")) { $("#pingOn").onclick = () => sitePing(true); $("#pingOff").onclick = () => sitePing(false); }
  fillHosts();
}
function fillHosts() {
  const rows = renderHosts.list.filter((h) => {
    const s = (LIVE.hosts[h.key] || {}).status;
    return (!hostFilter.q || (h.name + " " + (h.ip || "") + " " + (h.role || "")).toLowerCase().includes(hostFilter.q.toLowerCase()))
      && (!hostFilter.site || h.site === hostFilter.site) && (!hostFilter.status || s === hostFilter.status);
  });
  $("#hostTable").innerHTML = `<tr><th>Host</th><th>IP</th><th>Site</th><th>VLAN</th><th>Connected to</th><th>Status</th><th>Latency</th>${isAdmin() ? "<th>Ping</th>" : ""}</tr>` +
    rows.map((h) => {
      const s = LIVE.hosts[h.key] || {};
      return `<tr><td>${riskMark(h.key)}${esc(h.name)}<div class="muted">${esc(h.role || "")}</div></td><td class="mono">${esc(h.ip || "")}</td><td>${esc(h.site_name)}</td><td>${esc(h.vlan || "")}</td>
        <td class="muted">${h.conns.map((c) => esc(c.dev + " " + c.port)).join("<br>")}</td><td>${dot(s.status)}</td><td>${s.rtt != null ? Math.round(s.rtt * 10) / 10 + " ms" : ""}</td>
        ${isAdmin() ? `<td><input type="checkbox" data-hping="${esc(h.key)}" ${h.ping ? "checked" : ""} ${h.ip ? "" : "disabled"}></td>` : ""}</tr>`;
    }).join("");
  $$("[data-hping]").forEach((c) => (c.onchange = async () => { await api("/api/hosts/ping", { method: "POST", body: { keys: [c.dataset.hping], ping: c.checked } }); renderHosts.list.find((h) => h.key === c.dataset.hping).ping = c.checked; }));
}

/* ---------------- settings ---------------- */
async function renderSettings() {
  if (!isAdmin()) { $("#view").innerHTML = "<p>Admins only.</p>"; return; }
  const [s, users, auditRows] = await Promise.all([api("/api/settings"), api("/api/users"), api("/api/audit")]);
  const t = s.thresholds, a = s.alerts, k = s.keep;
  const num = (name, label, val, unit) => `<label>${label}<input name="${name}" type="number" step="any" value="${esc(val)}"> <span class="muted">${unit || ""}</span></label>`;
  $("#view").innerHTML = `<div class="page-h"><h2>Settings</h2></div>
  <div class="grid2">
  <div class="card"><h3>Triggers</h3><form id="thForm"><div class="form-row">
    ${num("ping_fails", "Missed pings before down", t.ping_fails)}${num("host_ping_fails", "Missed host pings", t.host_ping_fails)}${num("latency_ms", "Latency", t.latency_ms, "ms")}</div><div class="form-row">
    ${num("loss_pct", "Packet loss", t.loss_pct, "%")}${num("cpu_pct", "CPU", t.cpu_pct, "%")}${num("mem_pct", "Memory", t.mem_pct, "%")}</div><div class="form-row">
    ${num("util_pct", "Port use", t.util_pct, "%")}${num("err_per_min", "Port errors", t.err_per_min, "/min")}</div>
    <button class="btn primary">Save triggers</button></form></div>
  <div class="card"><h3>Keep data</h3><form id="keepForm"><div class="form-row">${num("history_days", "Raw samples", k.history_days, "days")}${num("trend_days", "Hourly trends", k.trend_days, "days")}</div>
    <button class="btn primary">Save</button></form>
    <h3 style="margin-top:18px">Topology</h3><p class="muted">After the port mapping changes, rebuild <span class="mono">topology/topology.json</span> with <span class="mono">tools/build_topology.py</span>, then reload it here. IPs and SNMP settings you entered are kept.</p>
    <button class="btn" id="resyncBtn">Reload topology</button> <span id="resyncOut" class="muted"></span></div>
  <div class="card"><h3>Alerts</h3><form id="alForm">
    <div class="form-row"><label>Send from severity<select name="min_severity"><option>Info</option><option>Warning</option><option>Average</option><option>High</option><option>Disaster</option></select></label></div>
    <h3 style="font-size:13px">E-mail (SMTP)</h3><div class="form-row"><label class="st"><input type="checkbox" name="email.enabled" ${a.email.enabled ? "checked" : ""}> On</label>
      <label>Server<input name="email.host" value="${esc(a.email.host)}"></label><label>Port<input name="email.port" type="number" value="${esc(a.email.port)}" style="width:80px"></label>
      <label class="st"><input type="checkbox" name="email.starttls" ${a.email.starttls ? "checked" : ""}> STARTTLS</label></div>
    <div class="form-row"><label>User<input name="email.user" value="${esc(a.email.user)}"></label><label>Password<input name="email.password" type="password" value="${esc(a.email.password)}"></label></div>
    <div class="form-row"><label>From<input name="email.sender" value="${esc(a.email.sender)}"></label><label>To (comma separated)<input name="email.to" value="${esc(a.email.to)}" style="width:260px"></label></div>
    <h3 style="font-size:13px">Microsoft Teams</h3><div class="form-row"><label class="st"><input type="checkbox" name="teams.enabled" ${a.teams.enabled ? "checked" : ""}> On</label><label>Webhook URL<input name="teams.url" value="${esc(a.teams.url)}" style="width:340px"></label></div>
    <h3 style="font-size:13px">Telegram</h3><div class="form-row"><label class="st"><input type="checkbox" name="telegram.enabled" ${a.telegram.enabled ? "checked" : ""}> On</label><label>Bot token<input name="telegram.token" type="password" value="${esc(a.telegram.token)}"></label><label>Chat ID<input name="telegram.chat_id" value="${esc(a.telegram.chat_id)}"></label></div>
    <h3 style="font-size:13px">Webhook (JSON)</h3><div class="form-row"><label class="st"><input type="checkbox" name="webhook.enabled" ${a.webhook.enabled ? "checked" : ""}> On</label><label>URL<input name="webhook.url" value="${esc(a.webhook.url)}" style="width:340px"></label></div>
    <div class="form-row"><button class="btn primary">Save alerts</button><button type="button" class="btn" id="testAlert">Send a test</button><span id="testAlertOut" class="muted"></span></div></form></div>
  <div class="card"><h3>Users</h3><table>${users.map((u) => `<tr><td>${esc(u.username)}</td><td>${esc(u.role)}</td><td>${u.username === ME.username ? "" : `<button class="btn small danger" data-deluser="${esc(u.username)}">Delete</button>`}</td></tr>`).join("")}</table>
    <form id="userForm" class="form-row" style="margin-top:10px"><label>Username<input name="username" required></label><label>Password<input name="password" type="password" minlength="8" required></label>
    <label>Role<select name="role"><option>viewer</option><option>admin</option></select></label><button class="btn primary">Add / update</button></form>
    <form id="bulkPwForm" class="form-row" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">
      <label>New password for all users<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
      <button class="btn danger">Change on all users</button>
    </form></div>
  </div>
  <div class="card"><h3>Audit log</h3><div class="log">${auditRows.map((r) => `<div><span class="muted">${esc(fmtTime(r.ts))}</span> <b>${esc(r.user)}</b> ${esc(r.action)} <span class="muted">${esc(r.detail)}</span></div>`).join("") || '<span class="muted">Empty</span>'}</div></div>`;
  $("#alForm").elements.min_severity.value = a.min_severity;
  const nums = (f) => Object.fromEntries([...new FormData(f)].map(([kk, vv]) => [kk, Number(vv)]));
  $("#thForm").onsubmit = async (e) => { e.preventDefault(); await api("/api/settings", { method: "PUT", body: { thresholds: nums(e.target) } }); toast("Saved"); };
  $("#keepForm").onsubmit = async (e) => { e.preventDefault(); await api("/api/settings", { method: "PUT", body: { keep: nums(e.target) } }); toast("Saved"); };
  $("#alForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, out = { min_severity: f.elements.min_severity.value };
    for (const ch of ["email", "teams", "telegram", "webhook"]) {
      out[ch] = {};
      $$(`[name^="${ch}."]`, f).forEach((i) => { const key = i.name.split(".")[1]; out[ch][key] = i.type === "checkbox" ? i.checked : i.type === "number" ? Number(i.value) : i.value; });
    }
    await api("/api/settings", { method: "PUT", body: { alerts: out } }); toast("Saved");
  };
  $("#testAlert").onclick = async () => { const r = await api("/api/settings/test-alert", { method: "POST" }); $("#testAlertOut").textContent = JSON.stringify(r.results); };
  $("#resyncBtn").onclick = async () => {
    const r = await api("/api/settings/resync", { method: "POST" });
    $("#resyncOut").textContent = `${r.devices} devices, ${r.hosts} hosts (built ${r.generated}). Reloading…`;
    setTimeout(() => location.reload(), 1200);
  };
  $("#userForm").onsubmit = async (e) => { e.preventDefault(); try { await api("/api/users", { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); renderSettings(); } catch (err) { toast(err.message); } };
  $("#bulkPwForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (!confirm("Change the login password for ALL users?")) return;
    try { const r = await api("/api/users/bulk-password", { method: "POST", body }); toast(`Updated password for ${r.count} user(s)`); e.target.reset(); } catch (err) { toast(err.message); }
  };
  $$("[data-deluser]").forEach((b) => (b.onclick = async () => { if (confirm(`Delete ${b.dataset.deluser}?`)) { await api(`/api/users/${encodeURIComponent(b.dataset.deluser)}`, { method: "DELETE" }); renderSettings(); } }));
}

/* ---------------- boot ---------------- */
api("/api/me").then(() => start()).catch(() => showLogin());

/* test hook, the same shape as window.__net in the 3D chart */
window.__app = { get LIVE() { return LIVE; }, get VERSION() { return VERSION; }, get TOPO() { return TOPO; }, STREAM, poll, applyState };
