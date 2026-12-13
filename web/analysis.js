/* Analysis (root-cause findings + AI assistant) and Logs pages, plus their settings. Loaded after app.js. */
"use strict";

const KIND = {
  device_down: "Device down", link_down: "Link down", flapping: "Link flapping", bottleneck: "Bottleneck",
  link_errors: "Link errors", sdwan_transport: "SD-WAN transport", restart: "Restart", hardware: "Hardware",
  l2_loop: "L2 loop", security: "Security", server: "Server", host: "Hosts",
};
const AN = { status: "open", sel: null, tab: "finding", chat: [], busy: false, timer: null, list: [] };
const LG = { q: "", device: "", site: "", etype: "", max_sev: "", minutes: 1440, live: true, timer: null };

/* ---------------- routing hook ---------------- */
const _route0 = route;
route = function (soft) {
  _route0(soft);
  clearInterval(AN.timer); clearInterval(LG.timer);
  if (ROUTE === "analysis") renderAnalysis(location.hash.split("/")[2]);
  else if (ROUTE === "logs") renderLogs();
};
(function addNav() {
  const set = $('#nav a[data-r="settings"]');
  set.insertAdjacentHTML("beforebegin", `<a href="#/analysis" data-r="analysis">Analysis <b id="nFind" class="cnt"></b></a><a href="#/logs" data-r="logs">Logs</a>`);
})();
const _summary0 = renderSummary;
renderSummary = function () {
  _summary0();
  const n = (LIVE.findings || []).length;
  $("#nFind").textContent = n || "";
};

/* ---------------- helpers ---------------- */
const fmtClock = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
function mdLite(t) {
  // enough markdown for the model's numbered answer: bold, code, line breaks
  return esc(t || "").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^#{1,4} (.*)$/gm, "<b>$1</b>").replace(/\n/g, "<br>");
}
function sevChip(s) { return `<span class="sev ${esc(s)}">${esc(s)}</span>`; }

/* ---------------- analysis page ---------------- */
async function renderAnalysis(selId) {
  if (selId) AN.sel = +selId;
  const [list, ai, sc] = await Promise.all([
    api(`/api/findings?status=${AN.status}&hours=72`), api("/api/ai/status"), api("/api/demo/scenarios"),
  ]);
  AN.list = list;
  if (!AN.sel && list.length) AN.sel = list[0].id;
  $("#view").innerHTML = `<div class="page-h"><h2>Analysis</h2>
      <span class="muted">Root causes found by correlating syslog, SNMP traps, polling, SD-WAN tunnels and the topology.</span><span class="grow"></span>
      ${sc.demo && isAdmin() ? `<select id="scSel"><option value="">Demo scenario…</option>${Object.entries(sc.scenarios).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select>` : ""}
      <span class="ai-pill ${ai.enabled ? (ai.ok === false ? "bad" : "on") : ""}" title="${esc(ai.error || "")}">AI: ${ai.enabled ? esc(ai.model) + (ai.busy ? " (thinking…)" : "") : "not configured"}</span>
      <div class="seg"><button data-st="open" class="${AN.status === "open" ? "on" : ""}">Open</button><button data-st="all" class="${AN.status === "all" ? "on" : ""}">Last 72 h</button></div></div>
    <div class="an-grid"><div class="an-list" id="anList"></div>
      <div class="an-main"><div class="tabs"><button data-tab="finding" class="${AN.tab === "finding" ? "on" : ""}">Finding</button>
        <button data-tab="chat" class="${AN.tab === "chat" ? "on" : ""}">Ask the network</button></div>
        <div id="anBody"></div></div></div>`;
  fillFindingList();
  $$(".seg [data-st]").forEach((b) => (b.onclick = () => { AN.status = b.dataset.st; AN.sel = null; renderAnalysis(); }));
  $$(".tabs [data-tab]").forEach((b) => (b.onclick = () => { AN.tab = b.dataset.tab; $$(".tabs [data-tab]").forEach((x) => x.classList.toggle("on", x === b)); fillMain(); }));
  if ($("#scSel")) $("#scSel").onchange = async (e) => {
    if (!e.target.value) return;
    const r = await api(`/api/demo/scenario/${e.target.value}`, { method: "POST" });
    toast(`${r.what}. Findings appear within a minute.`, 5000); e.target.value = "";
  };
  fillMain();
  AN.timer = setInterval(refreshList, 8000);
}
async function refreshList() {
  if (ROUTE !== "analysis") return;
  const list = await api(`/api/findings?status=${AN.status}&hours=72`).catch(() => null);
  if (!list) return;
  const sig = (l) => l.map((f) => `${f.id}:${f.title}:${f.ended}:${f.has_ai}`).join("|");
  if (sig(list) !== sig(AN.list)) {
    AN.list = list; fillFindingList();
    if (AN.tab === "finding" && !AN.busy) fillMain(true);
  }
}
function fillFindingList() {
  const L = AN.list;
  $("#anList").innerHTML = L.length ? L.map((f) => `<button class="fcard ${f.id === AN.sel ? "on" : ""} ${f.ended ? "ended" : ""}" data-f="${f.id}">
      <div class="fc-top">${sevChip(f.severity)}<span class="kind">${esc(KIND[f.kind] || f.kind)}</span>${f.has_ai ? '<span class="ai-dot" title="AI analysis ready">AI</span>' : ""}<span class="grow"></span>
        <span class="muted">${f.ended ? "resolved" : esc(since(f.started))}</span></div>
      <div class="fc-title">${esc(f.title)}</div><div class="muted">${esc(siteName(f.site))}</div></button>`).join("")
    : `<div class="empty"><b>Nothing to explain right now.</b><br>Findings show up here when a device, a cable, a transport or a link becomes the root cause of a problem.</div>`;
  $$("#anList [data-f]").forEach((b) => (b.onclick = () => { AN.sel = +b.dataset.f; AN.tab = "finding"; $$(".tabs [data-tab]").forEach((x) => x.classList.toggle("on", x.dataset.tab === "finding")); fillFindingList(); fillMain(); }));
}
async function fillMain(soft) {
  if (AN.tab === "chat") return fillChat();
  const body = $("#anBody");
  if (!AN.sel) { body.innerHTML = '<div class="empty">Pick a finding on the left.</div>'; return; }
  const f = await api(`/api/findings/${AN.sel}`).catch(() => null);
  if (!f) { body.innerHTML = '<div class="empty">This finding no longer exists.</div>'; return; }
  const d = f.detail || {}, imp = d.impact || {};
  const ev = (f.evidence || []).slice().sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  const top = soft ? $("#anBody").scrollTop : 0;
  body.innerHTML = `<div class="card f-head"><div class="fc-top">${sevChip(f.severity)}<span class="kind">${esc(KIND[f.kind] || f.kind)}</span>
        <span class="muted">${esc(siteName(f.site))} · started ${esc(fmtTime(f.started))}${f.ended ? ` · resolved ${esc(fmtTime(f.ended))}` : ""}</span></div>
      <h3>${esc(f.title)}</h3>
      <div class="root"><span class="muted">Root cause</span> <b class="mono">${esc(f.root || "")}</b>
        <a href="/3d/" class="btn small">3D map</a>${d.incident ? ` <a class="btn small" href="#/incident/${d.incident}">Cable plan (incident ${d.incident})</a>` : ""}</div>
      <p class="sum">${esc(d.summary || "")}</p>
      ${(d.actions || []).length ? `<h4>What to do</h4><ol class="acts">${d.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ol>` : ""}
      ${(imp.devices || []).length || (imp.hosts || []).length || (imp.sites || []).length ? `<h4>Impact</h4><div class="chips">
        ${(imp.sites || []).map((s) => `<span class="chip">${esc(siteName(s))}</span>`).join("")}
        ${(imp.devices || []).slice(0, 30).map((n) => `<a class="chip dev" href="#/device/${encodeURIComponent(n)}">${esc(n)}</a>`).join("")}
        ${(imp.hosts || []).slice(0, 30).map((n) => `<span class="chip host">${esc(n)}</span>`).join("")}
        ${imp.hosts_count > 30 ? `<span class="muted">+${imp.hosts_count - 30} hosts</span>` : ""}</div>` : ""}</div>
    <div class="card ai-card"><div class="page-h" style="margin:0"><h3 style="margin:0">AI analysis</h3><span class="grow"></span>
        <button class="btn small primary" id="aiBtn">${f.ai_summary ? "Analyze again" : "Analyze with AI"}</button></div>
      <div id="aiOut" dir="auto">${f.ai_summary ? `<div class="ai-text">${mdLite(f.ai_summary)}</div><div class="muted small">${esc(fmtTime(f.ai_at))}</div>`
        : '<p class="muted">The model reads this finding, checks it against the logs, the tunnels and the path, and writes the root cause, the evidence and the steps in plain language.</p>'}</div></div>
    <div class="card"><h3>Evidence (${ev.length})</h3>
      <table class="ev"><tr><th>Time</th><th>Device</th><th>Port</th><th>Code</th><th>Message</th></tr>
      ${ev.map((e) => `<tr class="k-${esc(e.kind)}"><td class="mono">${esc(fmtClock(e.ts))}</td><td>${e.device ? `<a href="#/logs" data-logdev="${esc(e.device)}">${esc(e.device)}</a>` : ""}</td>
        <td class="mono">${esc(e.port || "")}</td><td class="mono">${esc(e.kind === "change" ? "CONFIG" : e.code || (e.kind === "metric" ? "measured" : ""))}</td><td>${esc(e.msg || "")}</td></tr>`).join("")
        || '<tr><td colspan="5" class="muted">No log lines yet. The finding comes from polling; syslog from the devices adds evidence here.</td></tr>'}</table></div>`;
  if (soft) $("#anBody").scrollTop = top;
  $("#aiBtn").onclick = async () => {
    const out = $("#aiOut"); AN.busy = true; $("#aiBtn").disabled = true;
    out.innerHTML = '<p class="thinking">Investigating: reading the finding, the logs, the tunnels and the path…</p>';
    try {
      const r = await api(`/api/findings/${f.id}/analyze`, { method: "POST" });
      out.innerHTML = r.answer ? `<div class="ai-text">${mdLite(r.answer)}</div>${traceHtml(r)}` : `<p class="err">${esc(r.error || "No answer")}</p>`;
    } catch (e) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    AN.busy = false; $("#aiBtn").disabled = false; refreshList();
  };
  $$("[data-logdev]").forEach((a) => (a.onclick = () => { LG.device = a.dataset.logdev; LG.q = ""; }));
}
function traceHtml(r) {
  if (!r.trace || !r.trace.length) return "";
  return `<details class="trace"><summary>Looked at ${r.trace.length} data source(s) in ${r.seconds || "?"} s (${esc(r.model || "")})</summary>
    ${r.trace.map((t) => `<div class="mono">${esc(t.tool)}(${esc(JSON.stringify(t.args || {}))})</div>`).join("")}</details>`;
}
function fillChat() {
  const body = $("#anBody");
  const examples = ["What is the root cause of the current problems?", "ليه موقع البلاح بطيء النهارده؟",
    "Which links are the busiest right now and who is using them?", "What changed in the network in the last hour?"];
  body.innerHTML = `<div class="card chat"><div id="chatLog" class="chat-log">${AN.chat.length ? AN.chat.map(chatMsg).join("") :
      `<div class="empty">Ask about the network in Arabic or English. The assistant looks at the findings, logs, tunnels, ports and paths before it answers.
       <div class="ex">${examples.map((x) => `<button class="btn small" data-ex="${esc(x)}" dir="auto">${esc(x)}</button>`).join("")}</div></div>`}</div>
    <form id="chatForm" class="chat-form"><textarea id="chatQ" rows="2" dir="auto" placeholder="e.g. Why did Ballah lose the radar feed at 15:10?"></textarea>
      <button class="btn primary" ${AN.busy ? "disabled" : ""}>Ask</button></form></div>`;
  const log = $("#chatLog"); log.scrollTop = log.scrollHeight;
  $$("[data-ex]").forEach((b) => (b.onclick = () => { $("#chatQ").value = b.dataset.ex; $("#chatForm").requestSubmit(); }));
  $("#chatQ").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chatForm").requestSubmit(); } };
  $("#chatForm").onsubmit = async (e) => {
    e.preventDefault();
    const q = $("#chatQ").value.trim();
    if (!q || AN.busy) return;
    const history = AN.chat.filter((m) => m.content).map((m) => ({ role: m.role, content: m.content }));
    AN.chat.push({ role: "user", content: q }, { role: "assistant", pending: true });
    AN.busy = true; fillChat();
    try {
      const r = await api("/api/ai/chat", { method: "POST", body: { question: q, history } });
      AN.chat[AN.chat.length - 1] = { role: "assistant", content: r.answer || "", error: r.error, trace: r.trace, model: r.model, seconds: r.seconds };
    } catch (err) { AN.chat[AN.chat.length - 1] = { role: "assistant", error: err.message }; }
    AN.busy = false; if (ROUTE === "analysis" && AN.tab === "chat") fillChat();
  };
}
function chatMsg(m) {
  if (m.role === "user") return `<div class="msg user" dir="auto">${esc(m.content)}</div>`;
  if (m.pending) return '<div class="msg bot"><span class="thinking">Looking at the network…</span></div>';
  if (m.error && !m.content) return `<div class="msg bot err">${esc(m.error)}</div>`;
  return `<div class="msg bot" dir="auto"><div class="ai-text">${mdLite(m.content)}</div>${traceHtml(m)}</div>`;
}

/* ---------------- logs page ---------------- */
const ETYPES = ["link_down", "link_up", "link_admin_down", "ospf_down", "bgp_down", "bfd_down", "control_down", "restart", "power", "fan",
  "temperature", "stack", "stp", "mac_flap", "err_disable", "dup_ip", "cpu_high", "auth_fail", "account_locked", "config_change",
  "ha_failover", "vpn_down", "backup_fail", "backup_warning", "service_fail", "disk", "ntp", "other"];
async function renderLogs() {
  const st = await api("/api/logs/stats");
  const sites = Object.keys(SITE).sort();
  $("#view").innerHTML = `<div class="page-h"><h2>Logs</h2>
      <span class="muted">${st.last_hour} events in the last hour · ${st.received} since start · ${st.unknown_sources} from unknown senders ·
        syslog on UDP/TCP ${st.syslog_port}, traps on UDP ${st.trap_port} (inside the container)</span></div>
    <form id="lgForm" class="form-row lg-filters">
      <input name="q" placeholder="Search text or code" value="${esc(LG.q)}" style="width:220px">
      <input name="device" placeholder="Device" value="${esc(LG.device)}" list="devList" style="width:220px">
      <datalist id="devList">${Object.keys(DEV).map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
      <select name="site"><option value="">All sites</option>${sites.map((s) => `<option value="${esc(s)}" ${s === LG.site ? "selected" : ""}>${esc(siteName(s))}</option>`).join("")}</select>
      <select name="etype"><option value="">All types</option>${ETYPES.map((t) => `<option ${t === LG.etype ? "selected" : ""}>${t}</option>`).join("")}</select>
      <select name="max_sev"><option value="">Any severity</option>${["0 emergency", "1 alert", "2 critical", "3 error", "4 warning", "5 notice", "6 info"].map((x) => `<option value="${x[0]}" ${String(LG.max_sev) === x[0] ? "selected" : ""}>${x.slice(2)} and worse</option>`).join("")}</select>
      <select name="minutes">${[[15, "15 min"], [60, "1 hour"], [360, "6 hours"], [1440, "24 hours"], [10080, "7 days"]].map(([v, l]) => `<option value="${v}" ${+LG.minutes === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <label class="st"><input type="checkbox" name="live" ${LG.live ? "checked" : ""}> Live</label>
      <button class="btn primary">Search</button><button type="button" class="btn" id="lgClear">Clear</button></form>
    <div class="card" style="padding:0"><table class="logs" id="lgTable"></table></div>`;
  const f = $("#lgForm");
  f.onsubmit = (e) => { e.preventDefault(); readLogForm(); loadLogs(); };
  f.elements.live.onchange = () => { LG.live = f.elements.live.checked; };
  $("#lgClear").onclick = () => { Object.assign(LG, { q: "", device: "", site: "", etype: "", max_sev: "" }); renderLogs(); };
  await loadLogs();
  LG.timer = setInterval(() => { if (LG.live && ROUTE === "logs" && !document.activeElement.closest("form")) loadLogs(); }, 5000);
}
function readLogForm() {
  const f = $("#lgForm").elements;
  Object.assign(LG, { q: f.q.value.trim(), device: f.device.value.trim(), site: f.site.value, etype: f.etype.value, max_sev: f.max_sev.value, minutes: +f.minutes.value });
}
async function loadLogs() {
  const p = new URLSearchParams({ q: LG.q, device: LG.device, site: LG.site, etype: LG.etype, minutes: LG.minutes, limit: 400 });
  if (LG.max_sev !== "") p.set("max_sev", LG.max_sev);
  const rows = await api(`/api/logs?${p}`).catch(() => []);
  const t = $("#lgTable"); if (!t) return;
  t.innerHTML = `<tr><th>Time</th><th>Device</th><th>Port</th><th>Sev</th><th>Type</th><th>Code</th><th>Message</th></tr>` + (rows.map((r) =>
    `<tr class="s${r.severity}"><td class="mono">${esc(new Date(r.ts).toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }))}</td>
      <td>${r.device ? `<a href="#" data-dev="${esc(r.device)}">${esc(r.device)}</a>` : `<span class="muted">${esc(r.src)}</span>`}</td>
      <td class="mono">${esc(r.port || "")}</td><td><span class="lsev s${r.severity}">${esc(r.sev)}</span></td><td>${esc(r.etype)}</td>
      <td class="mono small">${esc(r.code || "")}</td><td class="lmsg">${esc(r.msg)}</td></tr>`).join("")
    || `<tr><td colspan="7" class="empty">No events match. Point the devices' syslog at this server (README, section "Logs").</td></tr>`);
  $$("[data-dev]", t).forEach((a) => (a.onclick = (e) => { e.preventDefault(); LG.device = a.dataset.dev; renderLogs(); }));
}

/* ---------------- settings: logs, SD-WAN, AI ---------------- */
const _settings0 = renderSettings;
renderSettings = async function () {
  await _settings0();
  if (!isAdmin()) return;
  const s = await api("/api/settings");
  const L = s.logs || {}, W = s.sdwan || {}, A = s.ai || {};
  const grid = $(".grid2");
  grid.insertAdjacentHTML("beforeend", `
  <div class="card"><h3>Log collection</h3><form id="lgSet">
    <div class="form-row"><label class="st"><input type="checkbox" name="syslog" ${L.syslog ? "checked" : ""}> Syslog (UDP/TCP 514)</label>
      <label class="st"><input type="checkbox" name="traps" ${L.traps ? "checked" : ""}> SNMP traps (UDP 162)</label></div>
    <div class="form-row"><label>Trap community<input name="trap_community" value="${esc(L.trap_community || "")}"></label>
      <label>Keep logs<input name="log_days" type="number" value="${esc((s.keep || {}).log_days || 30)}" style="width:80px"> <span class="muted">days</span></label></div>
    <div class="form-row"><label class="st"><input type="checkbox" name="known_sources_only" ${L.known_sources_only ? "checked" : ""}> Drop logs from addresses that are not in the topology</label></div>
    <button class="btn primary">Save</button></form></div>
  <div class="card"><h3>SD-WAN (vManage API)</h3><form id="wSet">
    <div class="form-row"><label class="st"><input type="checkbox" name="enabled" ${W.enabled ? "checked" : ""}> Read tunnels, control connections and alarms</label></div>
    <div class="form-row"><label>vManage URL<input name="url" value="${esc(W.url || "")}" placeholder="https://100.64.10.2" style="width:240px"></label>
      <label>Every<input name="interval" type="number" value="${esc(W.interval || 120)}" style="width:80px"> <span class="muted">s</span></label></div>
    <div class="form-row"><label>User (read-only)<input name="user" value="${esc(W.user || "")}"></label><label>Password<input name="password" type="password" value="${esc(W.password || "")}"></label></div>
    <div class="form-row"><label>Tunnel loss alarm<input name="loss_pct" type="number" step="any" value="${esc(W.loss_pct)}" style="width:80px"> <span class="muted">%</span></label>
      <label>Tunnel latency alarm<input name="latency_ms" type="number" value="${esc(W.latency_ms)}" style="width:90px"> <span class="muted">ms</span></label></div>
    <div class="form-row"><button class="btn primary">Save</button><span class="muted" id="wStat"></span></div></form></div>
  <div class="card"><h3>AI assistant (local model)</h3><form id="aiSet">
    <p class="muted">An OpenAI-compatible server inside the network: Ollama, vLLM or llama.cpp. Nothing leaves the network.</p>
    <div class="form-row"><label class="st"><input type="checkbox" name="enabled" ${A.enabled ? "checked" : ""}> On</label>
      <label>Server URL<input name="url" value="${esc(A.url || "")}" style="width:240px"></label><label>Model<input name="model" value="${esc(A.model || "")}" style="width:150px"></label></div>
    <div class="form-row"><label>API key (if any)<input name="api_key" type="password" value="${esc(A.api_key || "")}"></label>
      <label>Answer in<select name="language"><option value="ar">Egyptian Arabic</option><option value="en">English</option></select></label>
      <label>Timeout<input name="timeout" type="number" value="${esc(A.timeout || 240)}" style="width:80px"> <span class="muted">s</span></label></div>
    <div class="form-row"><label class="st"><input type="checkbox" name="auto_analyze" ${A.auto_analyze ? "checked" : ""}> Analyze new findings automatically from</label>
      <select name="min_severity">${["Warning", "Average", "High", "Disaster"].map((x) => `<option ${x === A.min_severity ? "selected" : ""}>${x}</option>`).join("")}</select></div>
    <div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" id="aiTest">Test connection</button><span class="muted" id="aiTestOut"></span></div></form></div>`);
  $("#aiSet").elements.language.value = A.language || "ar";
  api("/api/sdwan").then((r) => { $("#wStat").textContent = r.status.ok === false ? `Error: ${r.status.error}` : r.status.polled ? `${r.tunnels.length} tunnels, polled ${since(r.status.polled)} ago` : ""; });
  const form = (f) => Object.fromEntries([...f.elements].filter((i) => i.name).map((i) => [i.name, i.type === "checkbox" ? i.checked : i.type === "number" ? Number(i.value) : i.value]));
  $("#lgSet").onsubmit = async (e) => {
    e.preventDefault(); const v = form(e.target); const days = v.log_days; delete v.log_days;
    await api("/api/settings", { method: "PUT", body: { logs: v, keep: { ...s.keep, log_days: days } } }); toast("Saved");
  };
  $("#wSet").onsubmit = async (e) => { e.preventDefault(); await api("/api/settings", { method: "PUT", body: { sdwan: form(e.target) } }); toast("Saved"); };
  $("#aiSet").onsubmit = async (e) => { e.preventDefault(); await api("/api/settings", { method: "PUT", body: { ai: form(e.target) } }); toast("Saved"); };
  $("#aiTest").onclick = async () => {
    $("#aiTestOut").textContent = "Testing…";
    const r = await api("/api/ai/test", { method: "POST" });
    $("#aiTestOut").textContent = r.ok ? (r.model_present ? `OK. Model found (${r.models.length} model(s) on the server).` : `Server OK, but the model is not there. It has: ${r.models.join(", ") || "none"}`) : `Failed: ${r.error}`;
  };
};
