/* The Zabbix page, its card in Settings, and the risks on the Overview and device pages.
   Loaded last: it wraps route(), renderSettings() and renderDevice(). */
"use strict";

const ZP = { st: null, at: 0, q: "", only: "" };
const HOW = { address: "by address", name: "by name", chosen: "by hand", ambiguous: "name used at several sites", ignored: "left out" };

/* ---------------- the page ---------------- */
async function renderZabbix(soft) {
  if (soft && $("#zxPage")) {
    fillRisks();
    if (Date.now() - ZP.at > 25000 && !document.activeElement.closest("#zxHosts")) loadZabbix();
    return;
  }
  $("#view").innerHTML = `<div id="zxPage"><div class="page-h"><h2>Zabbix</h2><span class="muted" id="zxState"></span></div>
    <div class="card"><h3 id="zxHead">Open risks</h3><div id="zxRisks"></div></div>
    <div class="card"><div class="ov-h"><h3>Hosts in Zabbix</h3><span class="muted" id="zxCount"></span>
        <input id="zxQ" type="search" placeholder="Search" aria-label="Search the hosts" value="${esc(ZP.q)}">
        <select id="zxOnly" aria-label="Filter"><option value="">All</option><option value="none">Not on the map</option><option value="down">No answer</option></select></div>
      <p class="muted" style="margin:0 0 10px">Each host is tied to a device by its address, then by its name. A host that is not on the map still raises a popup, with no mark.</p>
      <table id="zxHosts"></table></div></div>`;
  $("#zxOnly").value = ZP.only;
  $("#zxQ").oninput = () => { ZP.q = $("#zxQ").value; fillHostsZ(); };
  $("#zxOnly").onchange = () => { ZP.only = $("#zxOnly").value; fillHostsZ(); };
  fillRisks();
  await loadZabbix();
}
async function loadZabbix() {
  ZP.at = Date.now();
  ZP.st = await api("/api/zabbix/status").catch(() => null);
  if (ROUTE === "zabbix" && $("#zxPage")) { fillRisks(); fillHostsZ(); }
}
function fillRisks() {
  const Z = ZBX.now, s = ZP.st || {};
  $("#zxState").innerHTML = !Z.on
    ? `Not connected. ${isAdmin() ? '<a href="#/settings">Connect it in Settings</a>' : "An administrator can connect it in Settings."}`
    : Z.ok === false
      ? `<span class="err">No contact: ${esc(Z.error || "")}</span>`
      : `${Z.demo ? "Demo data" : `Version ${esc(s.version || "")}`}, last read ${esc(new Date(Z.polled || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }))}${s.url ? `. <a href="${esc(s.url)}" target="_blank" rel="noopener">Open Zabbix</a>` : ""}`;
  const list = Z.problems.slice().sort((a, b) => b.level - a.level || (a.since < b.since ? 1 : -1));
  $("#zxHead").textContent = list.length ? `Open risks (${list.length})` : "Open risks";
  $("#zxRisks").innerHTML = !list.length
    ? `<p class="ov-none">${!Z.on ? "Nothing to show until Zabbix is connected." : Z.ok === false ? "Unknown until contact is back." : `No risk from ${esc(Z.min_severity || "Average")} up.`}</p>`
    : `<table class="zx-t"><tr><th>Severity</th><th>Where</th><th>Risk</th><th>Since</th><th></th></tr>${list.map((p) => `<tr>
        <td><span class="sev ${esc({ Information: "Info", "Not classified": "Info" }[p.severity] || p.severity)}">${esc(p.severity)}</span></td>
        <td>${p.objs.length ? `<a href="${esc(ZBX.link(p.objs[0]))}">${esc(ZBX.where(p))}</a>` : `${esc(p.zhost)} <span class="tag">not on the map</span>`}<div class="muted">${esc(siteName(p.site) || "")}</div></td>
        <td dir="auto">${esc(p.name)}${p.opdata ? `<div class="mono muted">${esc(p.opdata)}</div>` : ""}</td>
        <td title="${esc(fmtTime(p.since))}">${esc(ZBX.ago(p.since))}</td>
        <td class="zx-a">${p.acked ? '<span class="muted">Acknowledged</span>' : isAdmin() ? `<button type="button" data-zx-ack="${esc(p.id)}">Acknowledge</button>` : ""}${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">In Zabbix</a>` : ""}</td></tr>`).join("")}</table>`;
}
function fillHostsZ() {
  const all = (ZP.st && ZP.st.hosts) || [], q = ZP.q.toLowerCase();
  const on = all.filter((h) => h.objs.length).length;
  $("#zxCount").textContent = all.length ? `${on} of ${all.length} on the map` : "";
  const rows = all.filter((h) => (!q || [h.name, h.host, h.ip, ...h.objs.map((o) => o.name)].join(" ").toLowerCase().includes(q))
    && (!ZP.only || (ZP.only === "none" ? !h.objs.length : h.state === "down")));
  const map = (ZP.st && ZP.st.map) || {};
  $("#zxHosts").innerHTML = `<tr><th>Host in Zabbix</th><th>Address</th><th>State</th><th>On the map as</th>${isAdmin() ? "<th></th>" : ""}</tr>` + (rows.slice(0, 400).map((h) => `<tr data-h="${esc(h.host)}">
      <td>${esc(h.name)}${h.name !== h.host ? `<div class="muted">${esc(h.host)}</div>` : ""}</td><td class="mono">${esc(h.ip || "")}</td><td>${h.state ? dot(h.state) : '<span class="muted">No data</span>'}</td>
      <td>${h.objs.length ? h.objs.map((o) => `<a href="${esc(ZBX.link(o))}">${esc(o.name)}</a>`).join(", ") : '<span class="muted">Nothing</span>'} <span class="muted">${esc(HOW[h.how] || "")}</span></td>
      ${isAdmin() ? `<td><button type="button" class="btn small" data-zmap="${esc(h.host)}">Change</button></td>` : ""}</tr>`).join("")
    || `<tr><td colspan="5" class="empty">${all.length ? "No host matches." : "No hosts yet."}</td></tr>`);
  $$("[data-zmap]").forEach((b) => (b.onclick = () => mapDialog(all.find((h) => h.host === b.dataset.zmap), map)));
}
function mapDialog(h, map) {
  const opts = [...TOPO.devices.map((d) => [d.name, d.name, siteName(d.site)]), ...TOPO.hosts.map((x) => [x.key, `${x.name}${x.ip ? " " + x.ip : ""}`, siteName(x.site)])];
  const byText = new Map(opts.map(([k, t, s]) => [`${t} (${s})`, k]));
  const now = map[h.host] && map[h.host] !== "-" ? opts.find((o) => o[0] === map[h.host]) : null;
  modal(`<h2>${esc(h.name)}</h2><p class="muted">Which device or host is this on the map?</p><form id="zmForm">
      <div class="form-row"><label style="flex:1">Device or host<input name="t" list="zmList" autocomplete="off" value="${now ? esc(`${now[1]} (${now[2]})`) : ""}" placeholder="Type a name or an address"></label></div>
      <datalist id="zmList">${[...byText.keys()].map((t) => `<option value="${esc(t)}">`).join("")}</datalist>
      <p id="zmErr" class="err"></p>
      <div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" data-to="">Decide by itself</button><button type="button" class="btn" data-to="-">Leave out</button><button type="button" class="btn" id="mClose">Cancel</button></div></form>`);
  const save = async (target) => {
    try {
      await api("/api/zabbix/map", { method: "PUT", body: { host: h.host, target } });
      closeModal(); toast("Saved");
      setTimeout(loadZabbix, 1500);
    } catch (e) { $("#zmErr").textContent = e.message; }
  };
  $("#zmForm").onsubmit = (e) => {
    e.preventDefault();
    const k = byText.get(e.target.elements.t.value.trim());
    if (!k) { $("#zmErr").textContent = "Choose one from the list"; return; }
    save(k);
  };
  $$("#zmForm [data-to]").forEach((b) => (b.onclick = () => save(b.dataset.to)));
}

/* ---------------- settings ---------------- */
const _settingsZ = renderSettings;
renderSettings = async function () {
  await _settingsZ();
  if (!isAdmin() || !$(".grid2")) return;
  const c = (await api("/api/settings")).zabbix || {};
  $(".grid2").insertAdjacentHTML("afterbegin", `<div class="card" id="zxCard"><h3>Zabbix</h3><form id="zxSet">
    <p class="muted" style="margin-top:0">Marks a device red and opens a popup when Zabbix reports a risk on it. Nothing shows while all is well.</p>
    <div class="form-row"><label class="st"><input type="checkbox" name="enabled" ${c.enabled ? "checked" : ""}> On</label></div>
    <div class="form-row"><label style="flex:1">Zabbix address<input name="url" value="${esc(c.url || "")}" placeholder="http://10.2.1.50/zabbix" inputmode="url"></label></div>
    <div class="form-row"><label style="flex:1">API token<input name="token" type="password" autocomplete="off" value="${esc(c.token || "")}"></label></div>
    <p class="muted">No token yet? On any machine that reaches Zabbix: <code class="mono">python3 tools/zabbix_token.py http://ADDRESS/zabbix</code></p>
    <div class="form-row"><label>Show risks from<select name="min_severity">${["Warning", "Average", "High", "Disaster"].map((x) => `<option ${x === c.min_severity ? "selected" : ""}>${x}</option>`).join("")}</select></label>
      <label>Ask every<span><input name="interval" type="number" min="10" max="3600" value="${esc(c.interval || 30)}" style="width:80px"> s</span></label>
      <label>Only these host groups<input name="groups" value="${esc(c.groups || "")}" placeholder="All"></label></div>
    <div class="form-row"><label class="st"><input type="checkbox" name="popup" ${c.popup !== false ? "checked" : ""}> Popups</label>
      <label class="st"><input type="checkbox" name="sound" ${c.sound ? "checked" : ""}> Sound with each new risk</label>
      <label class="st"><input type="checkbox" name="verify_tls" ${c.verify_tls !== false ? "checked" : ""}> Check the certificate (https)</label></div>
    <div class="form-row"><label class="st"><input type="checkbox" name="trust_ping" ${c.trust_ping !== false ? "checked" : ""}> Count a device as up when Zabbix reaches it and this server does not</label></div>
    <div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" id="zxTest">Test connection</button></div><p class="muted" id="zxOut" role="status" style="margin:0"></p></form></div>`);
  const read = () => Object.fromEntries([...$("#zxSet").elements].filter((i) => i.name).map((i) => [i.name, i.type === "checkbox" ? i.checked : i.type === "number" ? Number(i.value) : i.value.trim()]));
  const say = (t, bad) => { $("#zxOut").textContent = t; $("#zxOut").className = bad ? "err" : "muted"; };
  const state = ZBX.now;
  if (state.demo) say("Demo data is on: the risks on the screen are made up. Test connection asks the address above for real.");
  else if (c.enabled) say(state.ok === false ? `No contact: ${state.error}` : state.polled ? `Connected. Last read ${since(state.polled)} ago.` : "Connecting…", state.ok === false);
  $("#zxSet").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/settings", { method: "PUT", body: { zabbix: read() } });
      toast("Saved"); say(read().enabled ? "Saved. The first answer comes in a few seconds." : "Saved. Zabbix is off.");
    } catch (err) { say(err.message, true); }
  };
  $("#zxTest").onclick = async () => {
    say("Asking Zabbix…");
    const r = await api("/api/zabbix/test", { method: "POST", body: read() }).catch((e) => ({ ok: false, error: e.message }));
    say(r.ok ? `Zabbix ${r.version} answers. ${r.hosts} hosts, ${r.matched} of them on the map, ${r.problems} open risk${r.problems === 1 ? "" : "s"}. ${r.note || ""}` : r.error, !r.ok || !!r.note);
  };
};

/* ---------------- device page ---------------- */
const _deviceZ = renderDevice;
renderDevice = async function (name, soft) {
  await _deviceZ(name, soft);
  if (!soft && $("#devLive")) ZBX.sheet(name, $("#devLive").parentElement, $("#devLive"));
};

/* ---------------- overview ---------------- */
const _siteStateZ = siteState;
siteState = function (key) {
  const s = _siteStateZ(key), risks = ZBX.of(key);
  s.risks = risks.length;
  if (risks.some((p) => p.level >= 3)) s.st = "bad";
  else if (risks.length && s.st === "ok") s.st = "warn";
  return s;
};
const _headlineZ = headline;
headline = function (sites, open) {
  const risks = ZBX.now.problems, down = sites.some((s) => s.bad.length);
  if (down || !risks.length) return _headlineZ(sites.filter((s) => s.bad.length || !s.risks), open);
  const at = [...new Set(risks.map((p) => p.site).filter(Boolean))].map(siteName);
  return `${risks.length} risk${risks.length > 1 ? "s" : ""} from Zabbix${at.length ? ": " + (at.length > 2 ? `${at.length} sites` : at.join(" and ")) : ""}`;
};
const _overviewZ = renderOverview;
renderOverview = function () {
  _overviewZ();
  const risks = ZBX.now.problems.slice().sort((a, b) => b.level - a.level), at = $(".ov-grid > div");
  if (!risks.length || !at) return;
  at.insertAdjacentHTML("afterbegin", `<div class="card"><div class="ov-h"><h3>Risks from Zabbix</h3><a href="#/zabbix">All ${risks.length > 6 ? risks.length : "risks"}</a></div>
    <div class="ov-list">${risks.slice(0, 6).map((p) => `<a href="${esc(p.objs.length ? ZBX.link(p.objs[0]) : "#/zabbix")}"><span><i class="sev ${esc(p.severity)}">${esc(p.severity)}</i></span><span>${esc(ZBX.where(p))}: ${esc(p.name)} <em>${esc(siteName(p.site) || "")}</em></span><em>${since(p.since)}</em></a>`).join("")}</div></div>`);
};

const _routeZ = route;
route = function (soft) {
  _routeZ(soft);
  ZBX.quiet(ROUTE === "zabbix"); // the list is on the screen: no popups over it
  if (ROUTE === "zabbix") renderZabbix(soft);
};
const _applyZ = applyState;
applyState = function (s) {
  if (TOPO && !ZP.named) { ZP.named = true; ZBX.names(Object.fromEntries(TOPO.sites.map((x) => [x.key, x.name]))); }
  _applyZ(s);
  if (ROUTE === "zabbix" && !$("#modal:not(.hidden)")) renderZabbix(true);
};
