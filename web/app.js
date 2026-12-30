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
const stLabel = NET.STATUS;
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
  SHELL.user(ME); NET.setAdmin(isAdmin());
  TOPO = await api("/api/topology");
  TOPO.devices.forEach((d) => (DEV[d.name] = d));
  TOPO.sites.forEach((s) => (SITE[s.key] = s));
  layoutMap();
  await NET.load(TOPO).catch(() => toast("The IP list could not be loaded. Search and the lists may miss names.", 6000));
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
  renderSummary(); renderBanner(); renderSimBanner(); subnav();
  if (ROUTE === "map") updateMap();
  // not while something is typed, or while text is marked to be copied
  else if ((["overview", "problems", "incident"].includes(ROUTE) || PAGES[ROUTE]) && !document.activeElement.closest("form, .modal") && !String(getSelection())) route(true);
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
FIND.mount(SHELL.slot()); // the search box, shared with the 3D page
function renderBanner() {
  const b = $("#incBanner");
  if (!LIVE.incidents.length) { b.classList.add("hidden"); return; }
  b.classList.remove("hidden");
  b.innerHTML = LIVE.incidents.map((i) => {
    const pct = i.steps_total ? Math.round(100 * i.steps_done / i.steps_total) : 100;
    const done = i.steps_total && i.steps_verified === i.steps_total;
    return `<div class="row"><b>Incident</b> <span><a href="#/device/${encodeURIComponent(i.device)}"><b>${esc(i.device)}</b></a> at ${esc(siteName(i.site))} went down ${esc(since(i.started))} ago.</span>
      <span>${i.steps_total ? `Cables moved ${i.steps_done}/${i.steps_total}, link up on ${i.steps_verified}` : "No cable to move"}</span>
      ${i.steps_total ? `<span class="progress"><i class="${done ? "done" : ""}" style="width:${pct}%"></i></span>` : ""}
      <a class="btn small" href="#/incident/${i.id}">Open cable plan</a></div>`;
  }).join("");
}

/* ---------------- router ----------------
   #/device/NAME/ports, #/hosts?site=BR-KAP&status=down: the page, then what it shows, then its filters.
   PAGES (pages.js, device-page.js) holds the pages of the inventory. */
const PAGES = {};
let ARGS = [], QUERY = new URLSearchParams();
const PART_OF = { incident: "problems", incidents: "problems", analysis: "problems", zabbix: "problems", person: "people", device: "devices", host: "hosts", site: "sites", vlan: "vlans", map: "topology", password: "overview" };
window.addEventListener("hashchange", () => route());
function route(soft) {
  const [path, query] = (location.hash.replace(/^#\/?/, "") || "map").split("?");
  const [r, ...args] = path.split("/").map((x) => { try { return decodeURIComponent(x); } catch (e) { return x; } });
  const prevRoute = ROUTE, was = ARGS[0], moved = prevRoute !== r || ARGS.join("/") !== args.join("/");
  ROUTE = r; ARGS = args; QUERY = new URLSearchParams(query || "");
  SHELL.active(PART_OF[r] || r);
  subnav();
  const v = $("#view");
  v.classList.toggle("full", r === "map");
  if (r !== "map") closeDrawer();
  if (!soft && (prevRoute !== r || was !== args[0])) scrollTo(0, 0);
  if (r === "map") { if (prevRoute !== "map" || !$("#mapWrap")) renderMap(); else updateMap(); }
  else if (r === "problems") renderProblems(soft);
  else if (r === "incidents") renderIncidents();
  else if (r === "incident") renderIncident(+args[0], soft);
  else if (r === "settings") renderSettings();
  else if (PAGES[r]) PAGES[r](args, soft, moved);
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
      ${DRILL ? `<button class="btn small danger" id="endDrill">End the failure test of ${esc(DRILL.device)}</button>` : ""}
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
    return `<tr><td>${portLink(name, p.p, true)}</td><td>${esc({ Active: "Connected", Spare: "Free" }[p.st] || p.st || "")}</td><td>${devLink(p.dst) || esc(p.role || "")}<div class="muted">${esc(p.dp || "")}${p.label ? " · " + esc(p.label) : ""}</div></td>
      <td>${!lp ? '<span class="muted">—</span>' : idle ? '<span class="muted">no link</span>' : p.st === "Backup" ? dot("moved").replace("moved<", "in use<") : dot(os === "up" ? "up" : "down")}${lp && lp.admin === "down" ? ' <span class="muted">shut</span>' : ""}</td>
      <td class="muted">${lp && lp.in_bps != null ? fmtBps(lp.in_bps) + " / " + fmtBps(lp.out_bps) : ""}</td></tr>`;
  }).join("");
  const dr = $("#drawer");
  dr.innerHTML = `<button class="btn small ghost close" id="drClose">Close</button>
    <h2>${esc(name)}</h2><div class="muted">${esc(siteName(d.site))} · ${esc(d.model || d.kind)}</div>
    <p>${dot(st)} ${L.cause ? `<span class="muted">behind ${devLink(L.cause)}</span>` : ""} ${L.maintenance ? '<span class="tag">Maintenance</span>' : ""}</p>
    <div class="kv">
      <div>IP</div><div class="mono">${esc(L.ip || "not set")}</div>
      <div>Latency / loss</div><div>${L.rtt != null ? L.rtt + " ms" : "—"} / ${L.loss != null ? L.loss + "%" : "—"}</div>
      <div>CPU / memory</div><div>${L.cpu != null ? Math.round(L.cpu) + "%" : "—"} / ${L.mem != null ? Math.round(L.mem) + "%" : "—"}</div>
      <div>Uptime</div><div>${L.uptime != null ? fmtDur(L.uptime) : "—"}</div>
      <div>SNMP</div><div>${ME.demo ? "demo data" : L.snmp ? (L.snmp_ok ? `v${esc(L.snmp)} OK · ${L.ports_matched || 0} ports matched` : `v${esc(L.snmp)} <span class="err">${esc(L.snmp_error || "no data")}</span>`) : '<span class="muted">not set</span>'}</div>
      ${d.stack ? `<div>Stack</div><div>${esc(d.stack)}</div>` : ""}${d.ha_peer ? `<div>HA peer</div><div>${esc(d.ha_peer)}${L.ha_sync === false ? ' <span class="err">out of sync</span>' : ""}</div>` : ""}
    </div>
    <div class="form-row" style="margin-top:12px">
      <a class="btn small" href="#/device/${encodeURIComponent(name)}">Open its page</a>
      <button class="btn small" id="drDrill">What if it fails?</button>
      ${ME.demo && isAdmin() ? (st === "down" ? `<button class="btn small ok" id="drRestore">Restore (demo)</button>` : `<button class="btn small danger" id="drFail">Simulate failure (demo)</button>`) : ""}
    </div>
    <h3 style="margin:14px 0 6px;font-size:14px">Ports</h3>
    <table class="ports"><tr><th>Port</th><th>Kind</th><th>Goes to</th><th>Link</th><th>In / Out</th></tr>${rows}</table>`;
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
  dr.innerHTML = `<button class="btn small ghost close" id="drClose">Close</button><h2>${esc(siteName(key))}</h2><p><a class="btn small" href="${NET.url.site(key).slice(1)}">Open its page</a></p>
    <table class="ports"><tr><th>Host</th><th>IP</th><th>Status</th><th>On</th></tr>${hs.map((h) => {
      const s = LIVE.hosts[h.key] || {};
      return `<tr><td>${riskMark(h.key)}${hostLink(h)}<div class="muted">${esc(h.role || "")}</div></td><td class="mono">${esc(h.ip || "")}</td><td>${dot(s.status)}</td><td class="muted">${h.conns.map((c) => esc(shortName(c.dev) + " " + c.port)).join("<br>")}</td></tr>`;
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
  modal(`<h2>If ${esc(name)} fails</h2><p class="muted">What goes down, and the cables to move that bring the rest back. This is a test on paper: nothing is changed on the network.</p>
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
let showSup = false;
async function renderProblems(soft) {
  const old = ARGS[0] === "history";
  if (old && soft) return; // the past does not change under the reader
  const list = old ? (await api("/api/problems?active=0&limit=500")).filter((p) => p.ended) : LIVE.problems;
  const rows = list.filter((p) => showSup || !p.suppressed_by), hidden = list.filter((p) => p.suppressed_by).length;
  const html = `<div class="page-h"><h2>${old ? "Problem history" : rows.length ? `${rows.length} open problem${rows.length === 1 ? "" : "s"}` : "No open problems"}</h2><span class="grow"></span>
    ${hidden ? `<label class="st"><input type="checkbox" id="showSup" ${showSup ? "checked" : ""}> Also show the ${hidden} that follow from another failure</label>` : ""}</div>
    ${rows.length ? `<table><tr><th>Severity</th><th>Problem</th><th>Where</th><th>Site</th><th>Started</th><th>${old ? "Lasted" : "For"}</th><th>${old ? "Seen by" : "Acknowledged"}</th></tr>
    ${rows.map((p) => `<tr class="${p.suppressed_by ? "supp" : ""}"><td><span class="sev ${esc(p.severity)}">${esc(p.severity)}</span></td>
      <td>${esc(p.title)}${p.suppressed_by ? `<div class="muted">Follows from ${devLink(p.suppressed_by)}</div>` : ""}</td><td>${problemLink(p)}</td><td>${siteLink(p.site)}</td>
      <td>${esc(fmtTime(p.started))}</td><td>${p.ended ? fmtDur((new Date(p.ended) - new Date(p.started)) / 1000) : since(p.started)}</td>
      <td>${p.acked_by ? esc(p.acked_by) : p.ended ? "" : `<button class="btn small" data-ack="${p.id}" title="Tells the others that you are on it">Acknowledge</button>`}</td></tr>`).join("")}</table>`
      : old ? '<p class="nomatch">No problem has ended yet.</p>' : `<p class="ov-none">NetTwin's own checks find nothing wrong.${ZBX.now.on && ZBX.now.problems.length ? ` <a href="#/zabbix">Zabbix reports ${ZBX.now.problems.length}</a>.` : ""} Earlier ones are under <a href="#/problems/history">History</a>.</p>`}`;
  if (ROUTE !== "problems") return;
  if (!setHtml($("#view"), html) && soft) return;
  if ($("#showSup")) $("#showSup").onchange = (e) => { showSup = e.target.checked; renderProblems(); };
  $$("[data-ack]").forEach((b) => (b.onclick = async () => { await api(`/api/problems/${b.dataset.ack}/ack`, { method: "POST" }); poll(true); }));
}

/* ---------------- incidents ---------------- */
async function renderIncidents() {
  const list = await api("/api/incidents");
  $("#view").innerHTML = `<div class="page-h"><h2>Incidents</h2></div>
    <table><tr><th>#</th><th>Device</th><th>Site</th><th>Status</th><th>Started</th><th>Ended</th><th>Cables</th></tr>
    ${list.map((i) => `<tr><td><a href="#/incident/${i.id}">${i.id}</a></td><td><a href="#/incident/${i.id}">${esc(i.device)}</a></td><td>${siteLink(i.site)}</td>
      <td>${i.status === "open" ? '<span class="sev Disaster">open</span>' : esc(i.status)}</td><td>${esc(fmtTime(i.started))}</td><td>${esc(fmtTime(i.ended))}</td>
      <td>${i.steps_done}/${i.steps_total} moved, ${i.steps_verified} link up</td></tr>`).join("") || `<tr><td colspan="7" class="nomatch">No device has gone down since NetTwin started keeping watch. When one does, its cable plan opens here.</td></tr>`}</table>`;
}
async function renderIncident(id, soft) {
  const i = await api(`/api/incidents/${id}`);
  if (soft && document.activeElement && document.activeElement.id === "noteText") return;
  const v = $("#view");
  v.innerHTML = `<div class="page-h"><h2>Incident ${i.id}: ${esc(i.device)} is down</h2>
      ${i.status === "open" ? '<span class="sev Disaster">open</span>' : `<span class="badge verified">${esc(i.status)}</span>`}<span class="grow"></span>
      <button class="btn small no-print" onclick="window.print()">Print / PDF</button>
      ${isAdmin() && i.status !== "closed" ? '<button class="btn small no-print" id="closeInc">Close incident</button>' : ""}</div>
    <div class="card"><div class="kv"><div>Device</div><div>${devLink(i.device)}</div><div>Site</div><div>${siteLink(i.site)}</div><div>Started</div><div>${esc(fmtTime(i.started))} (${esc(since(i.started))} ago)</div>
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

/* ---------------- settings ----------------
   One part at a time: every card names its tab, and the row of tabs above picks it. */
function settingsTab() {
  const t = ARGS[0] || "monitoring";
  $$("#view .card[data-tab]").forEach((c) => c.classList.toggle("hidden", c.dataset.tab !== t));
}
async function renderSettings() {
  if (!isAdmin()) { $("#view").innerHTML = "<p>Only an administrator can open Settings.</p>"; return; }
  const [s, users, auditRows] = await Promise.all([api("/api/settings"), api("/api/users"), api("/api/audit")]);
  const t = s.thresholds, a = s.alerts, k = s.keep;
  const num = (name, label, val, unit) => `<label>${label}<input name="${name}" type="number" step="any" value="${esc(val)}"> <span class="muted">${unit || ""}</span></label>`;
  $("#view").innerHTML = `<div class="page-h"><h2>Settings</h2></div>
  <div class="grid2">
  <div class="card" data-tab="monitoring"><h3>When to raise a problem</h3><form id="thForm"><div class="form-row">
    ${num("ping_fails", "Missed pings before down", t.ping_fails)}${num("host_ping_fails", "Missed host pings", t.host_ping_fails)}${num("latency_ms", "Latency", t.latency_ms, "ms")}</div><div class="form-row">
    ${num("loss_pct", "Packet loss", t.loss_pct, "%")}${num("cpu_pct", "CPU", t.cpu_pct, "%")}${num("mem_pct", "Memory", t.mem_pct, "%")}</div><div class="form-row">
    ${num("util_pct", "Port use", t.util_pct, "%")}${num("err_per_min", "Port errors", t.err_per_min, "/min")}</div>
    <button class="btn primary">Save</button></form></div>
  <div class="card" data-tab="monitoring"><h3>How long to keep readings</h3><form id="keepForm"><div class="form-row">${num("history_days", "Raw samples", k.history_days, "days")}${num("trend_days", "Hourly trends", k.trend_days, "days")}</div>
    <button class="btn primary">Save</button></form>
    <h3 style="margin-top:18px">Topology</h3><p class="muted">After the port mapping changes, rebuild <span class="mono">topology/topology.json</span> with <span class="mono">tools/build_topology.py</span>, then reload it here. IPs and SNMP settings you entered are kept.</p>
    <button class="btn" id="resyncBtn">Reload topology</button> <span id="resyncOut" class="muted"></span></div>
  <div class="card" data-tab="alerts"><h3>Where to send alerts</h3><form id="alForm">
    <div class="form-row"><label>Send from severity<select name="min_severity"><option>Info</option><option>Warning</option><option>Average</option><option>High</option><option>Disaster</option></select></label></div>
    <h4 class="sw"><label class="st"><input type="checkbox" name="email.enabled" ${a.email.enabled ? "checked" : ""}> E-mail (SMTP)</label></h4><div class="form-row">
      <label>Server<input name="email.host" value="${esc(a.email.host)}"></label><label>Port<input name="email.port" type="number" value="${esc(a.email.port)}" style="width:80px"></label>
      <label class="st"><input type="checkbox" name="email.starttls" ${a.email.starttls ? "checked" : ""}> STARTTLS</label></div>
    <div class="form-row"><label>User<input name="email.user" value="${esc(a.email.user)}"></label><label>Password<input name="email.password" type="password" value="${esc(a.email.password)}"></label></div>
    <div class="form-row"><label>From<input name="email.sender" value="${esc(a.email.sender)}"></label><label>To (comma separated)<input name="email.to" value="${esc(a.email.to)}" style="width:260px"></label></div>
    <h4 class="sw"><label class="st"><input type="checkbox" name="teams.enabled" ${a.teams.enabled ? "checked" : ""}> Microsoft Teams</label></h4><div class="form-row"><label>Webhook URL<input name="teams.url" value="${esc(a.teams.url)}" style="width:340px"></label></div>
    <h4 class="sw"><label class="st"><input type="checkbox" name="telegram.enabled" ${a.telegram.enabled ? "checked" : ""}> Telegram</label></h4><div class="form-row"><label>Bot token<input name="telegram.token" type="password" value="${esc(a.telegram.token)}"></label><label>Chat ID<input name="telegram.chat_id" value="${esc(a.telegram.chat_id)}"></label></div>
    <h4 class="sw"><label class="st"><input type="checkbox" name="webhook.enabled" ${a.webhook.enabled ? "checked" : ""}> Webhook (JSON)</label></h4><div class="form-row"><label>URL<input name="webhook.url" value="${esc(a.webhook.url)}" style="width:340px"></label></div>
    <div class="form-row"><button class="btn primary">Save alerts</button><button type="button" class="btn" id="testAlert">Send a test</button><span id="testAlertOut" class="muted"></span></div></form></div>
  <div class="card" data-tab="users"><h3>Users</h3><table>${users.map((u) => `<tr><td>${esc(u.username)}</td><td>${esc(u.role)}</td><td>${u.username === ME.username ? "" : `<button class="btn small danger" data-deluser="${esc(u.username)}">Delete</button>`}</td></tr>`).join("")}</table>
    <form id="userForm" class="form-row" style="margin-top:10px"><label>Username<input name="username" required></label><label>Password<input name="password" type="password" minlength="8" required></label>
    <label>Role<select name="role"><option>viewer</option><option>admin</option></select></label><button class="btn primary">Add / update</button></form>
    <form id="bulkPwForm" class="form-row" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">
      <label>New password for all users<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
      <button class="btn danger">Change on all users</button>
    </form></div>
  </div>
  <div class="card" data-tab="audit"><h3>Audit log</h3><div class="log">${auditRows.map((r) => `<div><span class="muted">${esc(fmtTime(r.ts))}</span> <b>${esc(r.user)}</b> ${esc(r.action)} <span class="muted">${esc(r.detail)}</span></div>`).join("") || '<span class="muted">Empty</span>'}</div></div>`;
  settingsTab();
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
