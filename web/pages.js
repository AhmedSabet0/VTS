/* The inventory pages: Sites, Hosts, Cables, VLANs, one page for each site, host and VLAN, and Help.
   Every name on them is a link to the page of that thing. The device pages are in device-page.js.
   Loaded after app.js, analysis.js, overview.js and zabbix-page.js. */
"use strict";

/* ---------------------------------------------------------------- names that lead somewhere */
const to = (href, text, cls) => `<a href="${esc(href.replace(/^\/(?=#)/, ""))}"${cls ? ` class="${cls}"` : ""}>${esc(text)}</a>`;
const devLink = (n, short) => (NET.data.devs.has(n) ? to(NET.url.dev(n), short ? shortName(n) : n) : esc(n || ""));
const siteLink = (k) => (k && NET.data.sites.has(k) ? to(NET.url.site(k), siteName(k)) : '<span class="muted">No site</span>');
const hostLink = (h) => to(NET.url.host(h.key), h.name);
const portLink = (d, p, short) => (NET.data.devs.has(d) ? `<a class="mono" href="${esc(NET.url.port(d, p).slice(1))}">${short ? "" : esc(d) + " "}${esc(p)}</a>` : `<span class="mono">${esc(d)} ${esc(p || "")}</span>`);
const vlanLink = (v, site) => {
  const { ids, trunk } = NET.vlansOf(v);
  if (!ids.length) return v == null || v === "N/A" ? "" : esc(v);
  return (trunk ? "Trunk " : "") + ids.map((i) => (NET.data.vlans.has(i) ? to(NET.url.vlan(i) + (site ? "/" + encodeURIComponent(site) : ""), i) : esc(i))).join(", ");
};
const endLink = (e) => (e.dev ? devLink(e.dev) + (e.port ? " " + portLink(e.dev, e.port, true) : "") : (e.host ? to(NET.url.host(e.host), e.name) : esc(e.name)) + (e.port ? ` <span class="mono muted">${esc(e.port)}</span>` : ""));
const ipText = (ip) => (ip ? `<span class="ipc"><span class="mono">${esc(ip)}</span><button type="button" data-copy="${esc(ip)}" title="Copy ${esc(ip)}" aria-label="Copy ${esc(ip)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 5.5v-3h8v8h-3M2.5 5.5h8v8h-8z"/></svg></button></span>` : '<span class="muted">None</span>');
// what a problem is about: a port, a device or a host
function problemLink(p) {
  const [d, port] = String(p.obj || "").split("|");
  if (NET.data.devs.has(d)) return port ? portLink(d, port) : devLink(d);
  const h = NET.data.byKey.get(String(p.key || "").replace(/^host_down:/, ""));
  return h ? hostLink(h) : esc(d);
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  e.preventDefault();
  SHELL.copy(b.dataset.copy).then((ok) => toast(ok ? `Copied ${b.dataset.copy}` : "The browser did not allow copying. Mark the text instead."));
});

const setHtml = (el, html) => {
  if (!el || el._h === html) return false;
  el.innerHTML = el._h = html;
  return true;
};
const pill = (st) => `<span class="pill ${esc(st)}">${esc(stLabel[st] || { ok: "All up", warn: "Needs a look", bad: "Has a fault", none: "No data yet" }[st] || st)}</span>`;
const crumbs = (...parts) => `<nav class="crumbs" aria-label="You are here">${parts.join('<i aria-hidden="true">/</i>')}</nav>`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
const probsOf = (test) => LIVE.problems.filter((p) => !p.suppressed_by && test(p));
const probRows = (list) =>
  list.map((p) => `<div class="ev"><span class="sev ${esc(p.severity)}">${esc(p.severity)}</span><span>${esc(p.title)}${p.suppressed_by && NET.data.devs.has(p.suppressed_by) ? `, follows from ${devLink(p.suppressed_by)}` : ""}</span><em>${p.ended ? `${esc(fmtTime(p.started))}, lasted ${esc(fmtDur((new Date(p.ended) - new Date(p.started)) / 1000))}` : `for ${since(p.started)}`}</em></div>`).join("");
const logRows = (rows) =>
  rows.map((r) => `<div class="ev"><time>${esc(new Date(r.ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }))}</time><span>${r.port ? `<span class="mono">${esc(r.port)}</span> ` : ""}${esc(r.msg)}</span><em>${esc(r.device || r.src || "")}</em></div>`).join("");

/* ---------------------------------------------------------------- the row of tabs under the top bar */
const SECTIONS = {
  problems: [
    ["problems", "Open now", "#/problems", () => LIVE.problems.filter((p) => !p.suppressed_by).length],
    ["analysis", "Root cause", "#/analysis", () => (LIVE.findings || []).length],
    ["incidents", "Incidents", "#/incidents", () => LIVE.incidents.length],
    ["zabbix", "Zabbix", "#/zabbix", () => (ZBX.now.on ? ZBX.now.problems.length : 0)],
    ["history", "History", "#/problems/history"],
  ],
  settings: [
    ["monitoring", "Monitoring", "#/settings/monitoring"],
    ["alerts", "Alerts", "#/settings/alerts"],
    ["zabbix", "Zabbix", "#/settings/zabbix"],
    ["ad", "Active Directory", "#/settings/ad"],
    ["logs", "Logs", "#/settings/logs"],
    ["sdwan", "SD-WAN", "#/settings/sdwan"],
    ["ai", "AI assistant", "#/settings/ai"],
    ["users", "Users", "#/settings/users"],
    ["audit", "Audit log", "#/settings/audit"],
  ],
};
const FAULT_LEAD = {
  problems: "Everything the checks find wrong now.",
  analysis: "Which device, cable or carrier started it, and the proof.",
  incidents: "One for each router, switch or firewall that went down, with the cables to move.",
  zabbix: "Risks that Zabbix reports.",
  history: "Problems that are over, newest first.",
};
function subnav() {
  const n = $("#subnav");
  const sec = PART_OF[ROUTE] === "problems" || ROUTE === "problems" ? "problems" : ROUTE === "settings" && isAdmin() ? "settings" : "";
  n.hidden = !sec;
  if (!sec || !LIVE) return;
  const cur = sec === "settings" ? ARGS[0] || "monitoring" : ROUTE === "problems" && ARGS[0] === "history" ? "history" : ROUTE === "incident" ? "incidents" : ROUTE;
  setHtml(n, `<div class="sn-t">${SECTIONS[sec].map(([k, t, href, cnt]) => {
    const c = cnt ? cnt() : 0;
    return `<a href="${href}"${k === cur ? ' aria-current="page"' : ""}>${t}${c ? `<b>${c}</b>` : ""}</a>`;
  }).join("")}</div>${sec === "problems" ? `<p>${FAULT_LEAD[cur] || ""}</p>` : ""}`);
}
/* tabs inside a page, kept in its address */
const tabs = (base, cur, list) => `<div class="ptabs" role="tablist">${list.filter(Boolean).map(([k, t, n]) => `<a role="tab" aria-selected="${k === cur}" href="${base}${k ? "/" + k : ""}">${t}${n != null ? `<b>${n}</b>` : ""}</a>`).join("")}</div>`;

/* ---------------------------------------------------------------- lists
   One table for every list: search, filters, sorting and download. What is chosen stays in the
   address, so a list can be kept as a bookmark or sent to somebody.
   cols: { t title, v value to sort and download, h html, c class } */
const LISTS = {};
function list(o, soft) {
  const v = $("#view"), root = $("#list");
  if (soft && root && root.dataset.id === o.id) return fillList(o);
  const f = o.filters || [];
  v.innerHTML = `<div id="list" data-id="${esc(o.id)}"><div class="page-h"><h2>${esc(o.title)}</h2><p class="lead">${o.lead || ""}</p></div>
    ${o.top || ""}<div class="bar"><input id="lq" type="search" placeholder="${esc(o.find || "Search this list")}" aria-label="Search this list" value="${esc(QUERY.get("q") || "")}">
      ${f.map((x) => `<select data-f="${x.k}" aria-label="${esc(x.t)}"><option value="">${esc(x.t)}</option>${x.o().map(([val, t]) => `<option value="${esc(val)}">${esc(t)}</option>`).join("")}</select>`).join("")}
      <span id="lcount" class="muted" role="status"></span><button type="button" class="btn small ghost" id="lclear" hidden>Clear filters</button>
      <span class="grow"></span>${o.tools || ""}<button type="button" class="btn small" id="lcsv">Download CSV</button></div>
    <div class="tw"><table class="lst"><thead></thead><tbody></tbody></table></div></div>`;
  f.forEach((x) => { const s = $(`[data-f="${x.k}"]`); s.value = QUERY.get(x.k) || ""; if (s.value !== (QUERY.get(x.k) || "")) s.value = ""; });
  const read = () => {
    const q = $("#lq").value.trim();
    q ? QUERY.set("q", q) : QUERY.delete("q");
    f.forEach((x) => { const val = $(`[data-f="${x.k}"]`).value; val ? QUERY.set(x.k, val) : QUERY.delete(x.k); });
    keepQuery(); fillList(o);
  };
  $("#lq").oninput = read;
  $$("#list [data-f]").forEach((s) => (s.onchange = read));
  $("#lclear").onclick = () => { $("#lq").value = ""; $$("#list [data-f]").forEach((s) => (s.value = "")); read(); };
  $("#lcsv").onclick = () => csv(o);
  $("#list thead").onclick = (e) => {
    const b = e.target.closest("[data-sort]");
    if (!b) return;
    const was = QUERY.get("sort") || "";
    QUERY.set("sort", was === b.dataset.sort ? "-" + b.dataset.sort : b.dataset.sort);
    keepQuery(); fillList(o);
  };
  // the whole row opens what its first link opens
  $("#list tbody").onclick = (e) => {
    if (e.target.closest("a, button, input, label, select") || String(getSelection())) return;
    const a = e.target.closest("tr") && $("a[href]", e.target.closest("tr"));
    if (a) location.href = a.href;
  };
  if (o.wire) o.wire();
  fillList(o);
}
function keepQuery() {
  const s = String(QUERY);
  history.replaceState(null, "", "#/" + [ROUTE, ...ARGS.map(encodeURIComponent)].join("/") + (s ? "?" + s : ""));
}
function listRows(o) {
  const words = (QUERY.get("q") || "").toLowerCase().split(/\s+/).filter(Boolean);
  const f = (o.filters || []).map((x) => [x, QUERY.get(x.k)]).filter((x) => x[1]);
  const rows = o.rows().filter((r) => f.every(([x, val]) => x.is(r, val)) && (!words.length || (o.text(r).toLowerCase(), words.every((w) => o.text(r).toLowerCase().includes(w)))));
  const [, minus, key] = /^(-?)(.*)$/.exec(QUERY.get("sort") || "");
  const c = o.cols.find((x) => x.t === key);
  if (c) {
    const empty = (x) => x == null || x === "";
    rows.sort((a, b) => {
      const x = c.v(a), y = c.v(b);
      if (empty(x) || empty(y)) return empty(x) - empty(y);
      return (typeof x === "number" && typeof y === "number" ? x - y : NET.num(x, y)) * (minus ? -1 : 1);
    });
  }
  return rows;
}
function fillList(o) {
  if (!$("#list")) return;
  const rows = listRows(o), all = o.rows().length, cols = o.cols.filter((c) => !c.off || !c.off());
  const [, minus, key] = /^(-?)(.*)$/.exec(QUERY.get("sort") || "");
  setHtml($("#list thead"), `<tr>${cols.map((c) => c.v ? `<th${c.t === key ? ` aria-sort="${minus ? "descending" : "ascending"}"` : ""}><button type="button" data-sort="${esc(c.t)}">${esc(c.t)}</button></th>` : `<th>${c.head || ""}</th>`).join("")}</tr>`);
  $("#lcount").textContent = rows.length === all ? plural(all, o.one, o.many) : `${rows.length} of ${plural(all, o.one, o.many)}`;
  const on = QUERY.get("q") || (o.filters || []).some((x) => QUERY.get(x.k));
  $("#lclear").hidden = !on;
  const max = LISTS[o.id] || 300;
  const changed = setHtml($("#list tbody"), rows.slice(0, max).map((r) => `<tr>${cols.map((c) => `<td${c.c ? ` class="${c.c}"` : ""}>${c.h(r)}</td>`).join("")}</tr>`).join("")
    + (rows.length > max ? `<tr><td colspan="${cols.length}"><button type="button" class="btn small" id="lmore">Show the other ${rows.length - max}</button></td></tr>` : "")
    || `<tr><td colspan="${cols.length}" class="nomatch">${on ? "Nothing matches. Clear the filters or try fewer letters." : esc(o.empty || "Nothing here yet.")}</td></tr>`);
  if ($("#lmore")) $("#lmore").onclick = () => { LISTS[o.id] = 1e9; fillList(o); };
  if (changed && o.after) o.after();
}
function csv(o) {
  const cols = o.cols.filter((c) => c.v && (!c.off || !c.off()));
  // a cell that starts like a formula is kept as text by Excel
  const cell = (x) => `"${String(x == null ? "" : x).replace(/^([=+@])/, "'$1").replace(/"/g, '""')}"`;
  const text = "\ufeff" + [cols.map((c) => cell(c.t)), ...listRows(o).map((r) => cols.map((c) => cell(c.v(r))))].map((r) => r.join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = `nettwin-${o.id}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const siteOptions = () => TOPO.sites.slice().sort((a, b) => a.order - b.order).map((s) => [s.key, s.name]);
const bySite = { k: "site", t: "All sites", o: siteOptions, is: (r, v) => (r.sites || [r.site]).includes(v) };

/* ---------------------------------------------------------------- sites */
const ratio = (a, b) => (b ? `<span class="${a < b ? "bad" : ""}">${a} of ${b}</span>` : '<span class="muted">None</span>');
const wanCell = (w) => !w ? '<span class="muted">None</span>' : `<span class="wan ${w.name.toLowerCase()} ${w.st}">${w.st === "down" ? "Down" : w.st === "up" ? "Up" : "No data"}</span>`;
PAGES.sites = (args, soft) => {
  const ord = (s) => s.order;
  const state = new Map(), st = (s) => state.get(s.key) || state.set(s.key, NET.siteState(s.key)).get(s.key);
  const wan = (s, n) => NET.wanOf(s.key).find((w) => w.name === n);
  const probs = (s) => probsOf((p) => p.site === s.key).length + ZBX.of(s.key).length;
  list({
    id: "sites", title: "Sites", one: "site", lead: "From Port Said in the north to Suez in the south.",
    rows: () => [...NET.data.sites.values()].sort((a, b) => ord(a) - ord(b)),
    text: (s) => `${s.name} ${s.key} ${s.kindText}`,
    filters: [
      { k: "type", t: "All types", o: () => [["radar", "Radar sites"], ["dc", "Data centers"], ["cc", "Control center"], ["office", "Offices"]], is: (s, v) => s.kind === v },
      { k: "state", t: "Any state", o: () => [["ok", "All up"], ["warn", "Needs a look"], ["bad", "Has a fault"], ["none", "No data yet"]], is: (s, v) => st(s).st === v },
    ],
    cols: [
      { t: "Site", v: (s) => s.name, h: (s) => `<i class="sdot ${st(s).st}"></i><b>${siteLink(s.key)}</b>` },
      { t: "Type", v: (s) => s.kindText, h: (s) => esc(s.kindText) },
      { t: "State", v: (s) => ["bad", "warn", "none", "ok"].indexOf(st(s).st), h: (s) => pill(st(s).st) },
      { t: "Devices up", v: (s) => st(s).up, h: (s) => ratio(st(s).up, st(s).devs) },
      { t: "Hosts answering", v: (s) => st(s).hup, h: (s) => ratio(st(s).hup, st(s).hosts) },
      { t: "MPLS", v: (s) => (wan(s, "MPLS") || {}).st, h: (s) => (s.kind === "dc" ? '<span class="muted">Hub</span>' : wanCell(wan(s, "MPLS"))) },
      { t: "Private1", v: (s) => (wan(s, "Private1") || {}).st, h: (s) => (s.kind === "dc" ? '<span class="muted">Hub</span>' : wanCell(wan(s, "Private1"))) },
      { t: "Open problems", v: probs, h: (s) => (probs(s) ? `<span class="bad">${probs(s)}</span>` : '<span class="muted">0</span>') },
      { h: (s) => to(NET.url.mapSite(s.key), "Map", "quiet") },
    ],
  }, soft);
};

/* one site */
PAGES.site = (args, soft, moved) => {
  const s = NET.data.sites.get(args[0]), tab = args[1] || "";
  if (!s) return void ($("#view").innerHTML = missing("site", args[0], "#/sites", "All sites"));
  const st = NET.siteState(s.key), wan = NET.wanOf(s.key), probs = probsOf((p) => p.site === s.key), risks = ZBX.of(s.key);
  const nets = [...NET.data.vlans.values()].map((v) => v.sites.get(s.key)).filter(Boolean);
  const base = `#/site/${encodeURIComponent(s.key)}`;
  if (!soft || !$("#sitePage")) {
    $("#view").innerHTML = `<div id="sitePage">${crumbs('<a href="#/sites">Sites</a>', esc(s.name))}
      <div class="page-h"><h2>${esc(s.name)}</h2><span id="sState"></span><span class="muted">${esc(s.kindText)}</span><span class="grow"></span>
        <a class="btn small" href="${esc(NET.url.mapSite(s.key))}">Show on the map</a><a class="btn small" href="/3d/?view=flows&site=${encodeURIComponent(s.key)}">Path to another site</a></div>
      <div id="sFacts" class="facts"></div><div id="sTabs"></div><div id="sBody"></div></div>`;
  }
  setHtml($("#sState"), pill(st.st));
  setHtml($("#sFacts"), [
    [`${st.up}<i> / ${st.devs || s.devs.length}</i>`, "Devices up", base, st.up < st.devs],
    [`${st.hup}<i> / ${st.hosts}</i>`, "Hosts answering", base + "/hosts", st.hup < st.hosts],
    ...(s.kind === "dc" ? [] : wan.map((w) => [w.st === "down" ? "Down" : w.st === "up" ? "Up" : "No data", w.name, base + "/cables", w.st === "down"])),
    [probs.length + risks.length, "Open problems", base + "/events", probs.length + risks.length > 0],
  ].map(([v, t, href, bad]) => `<a href="${href}" class="${bad ? "bad" : ""}"><b>${v}</b>${t}</a>`).join(""));
  setHtml($("#sTabs"), tabs(base, tab, [["", "Devices", s.devs.length], ["hosts", "Hosts", s.hosts.length], ["cables", "Cables", s.cables.length], ["vlans", "VLANs", nets.length], ["events", "Events"]]));
  const body = $("#sBody");
  if (tab === "events") return void ((!soft || moved || Date.now() - (body._at || 0) > 20000) && siteEvents(s, body, probs, risks));
  setHtml(body, tab === "hosts" ? hostTable(s.hosts, { site: true })
    : tab === "cables" ? cableTable(s.cables)
    : tab === "vlans" ? netTable(nets, { site: true })
    : s.devs.length ? `<div class="rack">${s.devs.slice().sort((a, b) => devOrder(a) - devOrder(b) || NET.num(a.name, b.name)).map(rackUnit).join("")}</div>${FP_LEGEND}` : `<p class="nomatch">No device of this site is in the port mapping.</p>`);
};
const devOrder = (d) => (d.kind === "router" ? 0 : d.kind === "fw" ? 1 : /-U-SW/.test(d.name) ? 2 : 3);
function rackUnit(d) {
  const L = LIVE.devices[d.name] || {};
  return `<section class="unit"><div class="u-h"><b>${devLink(d.name)}</b><span class="muted">${esc(d.kindText)}, ${dot(L.status || "unknown")}${L.rtt != null && L.status === "up" ? `, ${L.rtt} ms` : ""}</span>${ipText(L.ip || d.ip)}</div>${frontPanel(d)}</section>`;
}
async function siteEvents(s, body, probs, risks) {
  body._at = Date.now();
  const [logs, old] = await Promise.all([api(`/api/logs?site=${encodeURIComponent(s.key)}&minutes=10080&limit=60`).catch(() => []), api("/api/problems?active=0&limit=500").catch(() => [])]);
  if (ROUTE !== "site" || ARGS[0] !== s.key || ARGS[1] !== "events") return;
  setHtml(body, eventsHtml(probs.concat(LIVE.problems.filter((p) => p.suppressed_by && p.site === s.key)), risks, old.filter((p) => p.site === s.key && p.ended), logs, `#/logs?site=${encodeURIComponent(s.key)}`));
}
/* what is wrong now, what was wrong, and what the log says, for one site or device */
const eventsHtml = (probs, risks, old, logs, logHref) => `<div class="grid2"><div class="card"><h3>Open now</h3>${
    probs.length || risks.length ? risks.map((p) => `<div class="ev"><span class="sev ${esc(p.severity)}">${esc(p.severity)}</span><span>${esc(ZBX.where(p))}: ${esc(p.name)}</span><em>Zabbix</em></div>`).join("") + probRows(probs) : '<p class="ov-none">Nothing is wrong right now.</p>'}
    <h3 class="next">Over</h3>${old.length ? probRows(old.slice(0, 15)) : '<p class="muted">No earlier problem is on record.</p>'}</div>
  <div class="card"><div class="ov-h"><h3>Log, last 7 days</h3><a href="${logHref}">Open in Logs</a></div>${logs.length ? logRows(logs) : '<p class="muted">Nothing was logged. The devices have to send their syslog to this server for this list to fill.</p>'}</div></div>`;
const missing = (what, name, href, all) => `<div class="page-h"><h2>There is no ${what} called ${esc(name || "that")}</h2></div><p>It may have been renamed or taken out of the port mapping. <a href="${href}">${all}</a>, or press <kbd>Ctrl K</kbd> to search.</p>`;

/* ---------------------------------------------------------------- hosts */
const hostRtt = (h) => (LIVE.hosts[h.key] || {}).rtt;
const hostPorts = (h) => h.conns.length ? h.conns.map((c) => {
  const row = (NET.data.devs.get(c.dev) || { ports: [] }).ports.find((p) => p.p === c.port);
  return `${portLink(c.dev, c.port)}${row && row.st === "Backup" ? ' <span class="muted">backup</span>' : ""}`;
}).join("<br>") : h.virtual ? '<span class="muted">Virtual machine</span>' : '<span class="muted">Not in the port mapping</span>';
const hostRole = (h) => (h.role && h.role !== "VTS" ? h.role : (h.rec && h.rec.comp) || "");
const hostCols = (o = {}) => [
  { t: "Host", v: (h) => h.name, h: (h) => `<i class="sdot ${NET.hostState(h)}"></i>${riskMark(h.key)}<b>${hostLink(h)}</b>` },
  { t: "IP", v: (h) => h.ip, h: (h) => ipText(h.ip) },
  { t: "What it is", v: hostRole, h: (h) => esc(hostRole(h)) },
  { t: "Site", v: (h) => siteName(h.site) || "", h: (h) => siteLink(h.site), off: () => o.site },
  { t: "VLAN", v: (h) => h.vlan, h: (h) => vlanLink(h.vlan, h.site), off: () => o.vlan },
  { t: "Connected to", v: (h) => h.conns.map((c) => `${c.dev} ${c.port}`).join(" "), h: hostPorts },
  { t: "Status", v: (h) => ["down", "unknown", "up", "unmonitored", "listed"].indexOf(NET.hostState(h)), h: (h) => dot(NET.hostState(h)) },
  { t: "Ping", v: hostRtt, h: (h) => (hostRtt(h) != null ? `<span class="nw">${Math.round(hostRtt(h) * 10) / 10} ms</span>` : "") },
];
const plain = (cols, rows, none) => rows.length ? `<div class="tw"><table class="lst"><thead><tr>${cols.map((c) => `<th>${esc(c.t || "")}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${c.h(r)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p class="nomatch">${none}</p>`;
const hostTable = (rows, o) => plain(hostCols(o).filter((c) => !c.off || !c.off()), rows.slice().sort((a, b) => NET.num(a.ip, b.ip)), "No host.");

let pinging = false; // an admin chooses which hosts are pinged
PAGES.hosts = async (args, soft) => {
  if (args[0]) return void location.replace(`#/hosts?q=${encodeURIComponent(args[0].split("|")[0])}`); // addresses of versions before 4.6
  if (isAdmin() && pinging && (!PAGES.hosts.cfg || !soft)) PAGES.hosts.cfg = new Map((await api("/api/hosts")).map((h) => [h.key, h.ping]));
  const cfg = PAGES.hosts.cfg || new Map();
  const o = {
    id: "hosts", title: "Hosts", one: "host", lead: "Servers, workstations, cameras, printers and virtual machines, from the port mapping and the IP list.",
    find: "Name, IP, or what it is", rows: () => NET.data.hosts,
    text: (h) => `${h.name} ${h.aka || ""} ${h.akaRole || ""} ${h.ip || ""} ${hostRole(h)} ${(h.rec && h.rec.desc) || ""} ${siteName(h.site) || ""}`,
    filters: [bySite,
      { k: "status", t: "Any status", o: () => ["up", "down", "unknown", "unmonitored", "listed"].map((x) => [x, stLabel[x]]), is: (h, v) => NET.hostState(h) === v },
      { k: "kind", t: "Physical and virtual", o: () => [["phys", "Physical"], ["vm", "Virtual machines"]], is: (h, v) => (v === "vm") === !!h.virtual }],
    cols: hostCols().concat({ t: "Checked", h: (h) => h.pinged && h.ip ? `<label class="st"><input type="checkbox" data-hping="${esc(h.key)}" ${cfg.get(h.key) !== false ? "checked" : ""}> Ping</label>` : '<span class="muted">Not in the port mapping</span>', head: "Checked with ping", off: () => !pinging }),
    tools: isAdmin() ? (pinging ? '<button type="button" class="btn small" data-hsite="1">Ping all in this site</button><button type="button" class="btn small" data-hsite="">Stop for this site</button><button type="button" class="btn small primary" id="hDone">Done</button>' : '<button type="button" class="btn small" id="hPick">Choose what to ping</button>') : "",
    wire: () => {
      if ($("#hPick")) $("#hPick").onclick = () => { pinging = true; route(); };
      if ($("#hDone")) $("#hDone").onclick = () => { pinging = false; route(); };
      $$("[data-hsite]").forEach((b) => (b.onclick = async () => {
        const site = QUERY.get("site");
        if (!site) return toast("Choose a site in the list first");
        await api("/api/hosts/ping", { method: "POST", body: { site, ping: !!b.dataset.hsite } });
        toast(`${b.dataset.hsite ? "Pinging" : "No longer pinging"} the hosts at ${siteName(site)}`); route();
      }));
    },
    after: () => $$("[data-hping]").forEach((c) => (c.onchange = async () => {
      await api("/api/hosts/ping", { method: "POST", body: { keys: [c.dataset.hping], ping: c.checked } });
      cfg.set(c.dataset.hping, c.checked);
    })),
  };
  list(o, soft);
};

/* one host */
PAGES.host = (args, soft) => {
  const h = NET.data.byKey.get(args.join("/"));
  if (!h) return void ($("#view").innerHTML = missing("host", (args[0] || "").split("|")[0], "#/hosts", "All hosts"));
  const st = NET.hostState(h), r = h.rec || {}, rtt = hostRtt(h), e = h.ip && NET.subnetOf(h.ip);
  const mates = e ? e.hosts.filter((x) => x !== h) : [];
  if (!soft || !$("#hostPage")) {
    $("#view").innerHTML = `<div id="hostPage">${crumbs('<a href="#/hosts">Hosts</a>', siteLink(h.site), esc(h.name))}
      <div class="page-h"><h2>${esc(h.name)}</h2><span id="hState"></span><span class="muted">${esc(hostRole(h))}</span><span class="grow"></span>
        ${h.ip ? '<button type="button" class="btn small" id="hPing">Ping it now</button>' : ""}${h.ip ? `<a class="btn small" href="${esc(NET.url.test(h.ip))}">Test a connection from it</a>` : ""}${h.conns.length ? `<a class="btn small" href="${esc(NET.url.mapHost(h.key))}">Show in 3D</a>` : ""}</div>
      <p id="hPingOut" role="status" hidden></p><div id="hCables"></div>
      <div class="grid2"><div class="card" id="hCard"><h3>Address</h3><div class="kv" id="hKv"></div></div><div class="card"><h3>Same network${e ? `, ${esc(e.net.text)}` : ""}</h3><div id="hMates"></div></div></div></div>`;
    if ($("#hPing")) $("#hPing").onclick = () => pingNow(h.ip, $("#hPing"), $("#hPingOut"));
    ZBX.sheet(h.key, $("#hCard"), $("#hKv"));
  }
  setHtml($("#hState"), pill(st));
  setHtml($("#hCables"), h.conns.length ? `<div class="card"><h3>Connected to</h3>${h.conns.map((c) => cableLine(NET.data.ofPort.get(`${c.dev}|${c.port}`), c)).join("")}</div>`
    : `<div class="card"><h3>Connected to</h3><p style="margin:0">${h.virtual ? "This is a virtual machine, so no cable leads to it. The IP list does not say which server it runs on." : "No port in the port mapping leads to this host. It is known from the IP list only."}</p></div>`);
  const kv = [["IP", ipText(h.ip)], ["Status", `${dot(st)}${rtt != null ? ` <span class="muted">${Math.round(rtt * 10) / 10} ms</span>` : ""}`], ["Site", siteLink(h.site)], ["VLAN", vlanLink(h.vlan, h.site)],
    ["Subnet", e ? esc(e.net.text) : ""], ["Gateway", r.gw ? `<span class="mono">${esc(r.gw)}</span>` : ""], ["What it is", esc(hostRole(h))], ["System", esc(r.desc && r.desc !== "NA" ? r.desc : "")],
    ["Kind", esc(r.type || "")], ["Location", esc(r.loc && r.loc !== "NA" ? r.loc : "")],
    ["Other name", h.aka ? `${esc(h.aka)}${h.akaRole ? `, ${esc(h.akaRole)}` : ""}<div class="muted">This is what the IP list has at the address. The port mapping has ${esc(h.name)}.</div>` : ""]];
  setHtml($("#hKv"), kv.filter((x) => x[1]).map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join(""));
  setHtml($("#hMates"), !e ? '<p class="muted">The subnet of this host is not in the IP list.</p>'
    : `${mates.length ? `<table class="mini">${mates.slice(0, 12).map((x) => `<tr><td><i class="sdot ${NET.hostState(x)}"></i>${hostLink(x)}</td><td class="mono">${esc(x.ip || "")}</td><td class="muted">${esc(hostRole(x))}</td></tr>`).join("")}</table>` : '<p class="muted">Nothing else is listed in this subnet.</p>'}
      <p style="margin:10px 0 0">${to(`${NET.url.vlan(e.vlan)}/${encodeURIComponent(e.site)}`, mates.length > 12 ? `All ${mates.length + 1} in VLAN ${e.vlan} here` : `VLAN ${e.vlan}`)}</p>`);
};
async function pingNow(ip, btn, out) {
  btn.disabled = true; out.hidden = false; out.className = "say"; out.textContent = `Pinging ${ip}…`;
  try {
    const r = await api("/api/tools/ping", { method: "POST", body: { ip } });
    out.className = "say " + (r.alive ? "good" : "bad");
    out.textContent = r.alive ? `${ip} answers: ${r.received} of ${r.sent} replies, ${r.avg_ms} ms on average.${r.demo ? " Demo data, not a real ping." : ""}` : `${ip} does not answer. ${r.sent} sent, none came back.${r.demo ? " Demo data, not a real ping." : ""}`;
  } catch (e) { out.className = "say bad"; out.textContent = e.message; }
  btn.disabled = false;
}

/* a cable from end to end, with its label on it */
function cableLine(c, conn) {
  const row = conn && (NET.data.devs.get(conn.dev) || { ports: [] }).ports.find((p) => p.p === conn.port);
  if (!c) {
    if (!row) return "";
    const now = NET.data.primary.get(`${conn.dev}|${conn.port}`);
    return `<div class="cline idle"><div class="ce">${devLink(conn.dev)}${portLink(conn.dev, conn.port, true)}</div><div class="cw"><span>No cable</span></div><div class="ce"><span>Backup port${now ? `, takes over from ${portLink(now.dev, now.port)}` : ""}</span></div></div>`;
  }
  const st = NET.cableState(c), tag = [c.label, c.knc && "KNC " + c.knc].filter(Boolean).join(", ") || "No label";
  const end = (x) => `<div class="ce">${x.dev ? devLink(x.dev) : x.host ? to(NET.url.host(x.host), x.name) : esc(x.name)}${x.port ? (x.dev ? portLink(x.dev, x.port, true) : `<span class="mono">${esc(x.port)}</span>`) : ""}</div>`;
  const flip = conn && c.b.dev === conn.dev && c.b.port === conn.port; // the end asked about stands first
  return `<div class="cline ${st}">${end(flip ? c.b : c.a)}<div class="cw"><span>${esc(tag)}</span><small>${st === "up" ? "Link up" : st === "down" ? "Link down" : "No reading"}</small></div>${end(flip ? c.a : c.b)}</div>`;
}

/* ---------------------------------------------------------------- cables and ports */
const CABLE_TYPE = { wan: "Between sites", net: "Between devices", host: "To a host" };
const cableCols = [
  { t: "Label", v: (c) => c.label, h: (c) => `<i class="sdot ${NET.cableState(c)}"></i>${c.label ? `<b><a href="${esc(NET.url.port(c.a.dev, c.a.port).slice(1))}">${esc(c.label)}</a></b>` : `<a href="${esc(NET.url.port(c.a.dev, c.a.port).slice(1))}">No label</a>`}` },
  { t: "KNC", v: (c) => c.knc, h: (c) => `<span class="mono">${esc(c.knc)}</span>` },
  { t: "From", v: (c) => `${c.a.dev} ${c.a.port}`, h: (c) => endLink(c.a) },
  { t: "To", v: (c) => `${c.b.dev || c.b.name} ${c.b.port || ""}`.trim(), h: (c) => endLink(c.b) },
  { t: "VLAN", v: (c) => (c.vlan == null || c.vlan === "N/A" ? "" : c.vlan), h: (c) => vlanLink(c.vlan, c.sites[0]) },
  { t: "Type", v: (c) => CABLE_TYPE[c.type], h: (c) => esc(CABLE_TYPE[c.type]) },
  { t: "Link", v: (c) => ["down", "unknown", "up"].indexOf(NET.cableState(c)), h: (c) => dot({ up: "up", down: "down", unknown: "unknown" }[NET.cableState(c)]) },
];
const cableTable = (rows) => plain(cableCols, rows.slice().sort((a, b) => "wan net host".indexOf(a.type) - "wan net host".indexOf(b.type) || NET.num(a.a.dev, b.a.dev) || NET.num(a.a.port, b.a.port)), "No cable.");
const portsOf = (st) => [...NET.data.devs.values()].flatMap((d) => d.ports.filter((p) => p.st === st).map((p) => ({ d, p, site: d.site })));
PAGES.cables = (args, soft) => {
  const show = QUERY.get("show") || "", ports = show === "backup" || show === "free";
  const top = `<div class="ptabs">${[["", "Cables", NET.data.cables.length], ["backup", "Backup ports", portsOf("Backup").length], ["free", "Free ports", portsOf("Spare").length]].map(([k, t, n]) => `<a href="#/cables${k ? "?show=" + k : ""}" aria-selected="${k === show}">${t}<b>${n}</b></a>`).join("")}</div>`;
  const devCol = { t: "Device", v: (x) => x.d.name, h: (x) => `<i class="sdot ${NET.portState(x.d.name, x.p.p)}"></i><b>${devLink(x.d.name)}</b>` };
  const portCol = { t: "Port", v: (x) => x.p.p, h: (x) => portLink(x.d.name, x.p.p, true) };
  const siteCol = { t: "Site", v: (x) => siteName(x.site), h: (x) => siteLink(x.site) };
  const vlanCol = { t: "VLAN", v: (x) => (NET.vlansOf(x.p.vlan).ids.length ? x.p.vlan : ""), h: (x) => vlanLink(x.p.vlan, x.site) };
  const linkUp = (x) => NET.portState(x.d.name, x.p.p) === "up";
  const kind = { k: "type", t: "All device types", o: () => [["router", "Routers"], ["switch", "Switches"], ["fw", "Firewalls"]], is: (x, v) => x.d.kind === v };
  if (!ports)
    return list({
      id: "cables", title: "Cables and ports", one: "cable", top, lead: "Every cable in the port mapping with its two ends.", find: "Label, KNC number, device or host",
      rows: () => NET.data.cables, text: (c) => `${c.label} ${c.knc} ${c.a.dev} ${c.a.port} ${c.b.dev || c.b.name} ${c.b.port || ""} ${c.role}`,
      filters: [bySite, { k: "type", t: "All types", o: () => Object.entries(CABLE_TYPE), is: (c, v) => c.type === v }, { k: "link", t: "Up and down", o: () => [["up", "Up"], ["down", "Down"], ["unknown", "No reading"]], is: (c, v) => NET.cableState(c) === v }],
      cols: cableCols,
    }, soft);
  const now = (x) => NET.data.primary.get(`${x.d.name}|${x.p.p}`);
  list(show === "backup" ? {
    id: "backup-ports", title: "Cables and ports", one: "backup port", top, lead: "Configured to take over from another port. No cable is in them.", find: "Device, port or host",
    rows: () => portsOf("Backup"), text: (x) => `${x.d.name} ${x.p.p} ${x.p.dst || ""} ${x.p.role || ""} ${x.p.note || ""}`, filters: [bySite, kind],
    cols: [devCol, portCol, { t: "Configured for", v: (x) => (NET.blank(x.p.dst) ? x.p.role : `${x.p.dst} ${NET.blank(x.p.dp) ? "" : x.p.dp}`.trim()), h: (x) => { const c = now(x) && NET.data.ofPort.get(`${now(x).dev}|${now(x).port}`); return NET.blank(x.p.dst) ? esc(x.p.role || "") : c && c.b.host ? to(NET.url.host(c.b.host), x.p.dst) : devLink(x.p.dst); } },
      { t: "Takes over from", v: (x) => (now(x) ? `${now(x).dev} ${now(x).port}` : ""), h: (x) => (now(x) ? portLink(now(x).dev, now(x).port) : `<span class="muted">${esc(x.p.note || "")}</span>`) }, vlanCol, siteCol],
  } : {
    id: "free-ports", title: "Cables and ports", one: "free port", top, lead: "Nothing is planned on these. Some already have a VLAN or a purpose set.", find: "Device or purpose",
    rows: () => portsOf("Spare"), text: (x) => `${x.d.name} ${x.p.p} ${x.p.role || ""} ${x.p.vlan || ""} ${x.p.link || ""}`, filters: [bySite, kind],
    cols: [devCol, portCol, { t: "Set aside for", v: (x) => (x.p.role && x.p.role !== "Spare" ? x.p.role : ""), h: (x) => esc(x.p.role && x.p.role !== "Spare" ? x.p.role : "") }, vlanCol, { t: "Cable type", v: (x) => x.p.link, h: (x) => esc(x.p.link || "") }, siteCol,
      { t: "Link", v: (x) => (linkUp(x) ? 0 : 1), h: (x) => (linkUp(x) ? '<span class="bad">Something is plugged in</span>' : '<span class="muted">Empty</span>') }],
  }, soft);
};

/* ---------------------------------------------------------------- VLANs and subnets */
const usedIn = (e) => new Set([...e.hosts, ...e.devs].map((x) => x.ip).filter(Boolean)).size;
const netUse = (e) => NET.data.vlans.get(e.vlan).use;
const netCols = (o = {}) => [
  { t: "VLAN", v: (e) => +e.vlan, h: (e) => `<b>${to(`${NET.url.vlan(e.vlan)}/${encodeURIComponent(e.site)}`, e.vlan)}</b>` },
  { t: "Site", v: (e) => siteName(e.site), h: (e) => siteLink(e.site), off: () => o.site },
  { t: "Subnet", v: (e) => (e.net ? e.net.text : ""), h: (e) => (e.net ? `<span class="mono">${esc(e.net.text)}</span>` : '<span class="muted">Not in the IP list</span>') },
  { t: "Gateway", v: (e) => e.gw, h: (e) => `<span class="mono">${esc(e.gw)}</span>` },
  { t: "Used for", v: netUse, h: (e) => esc(netUse(e)) },
  { t: "Addresses", v: usedIn, h: (e) => usedIn(e) || '<span class="muted">0</span>' },
  { t: "Ports", v: (e) => e.ports.length, h: (e) => e.ports.length || (e.trunks ? '<span class="muted">Trunks only</span>' : '<span class="muted">0</span>') },
];
const netTable = (rows, o) => plain(netCols(o).filter((c) => !c.off || !c.off()), rows.slice().sort((a, b) => a.vlan - b.vlan), "No VLAN.");
PAGES.vlans = (args, soft) =>
  list({
    id: "vlans", title: "VLANs and subnets", one: "row", lead: "A VLAN number is a different network at each site, so every site has its own row.", find: "VLAN, subnet or purpose",
    rows: () => [...NET.data.vlans.values()].sort((a, b) => a.id - b.id).flatMap((v) => [...v.sites.values()].sort((a, b) => (SITE[a.site] || {}).order - (SITE[b.site] || {}).order)),
    text: (e) => `vlan ${e.vlan} ${e.net ? e.net.text : ""} ${e.gw} ${siteName(e.site)} ${netUse(e)}`,
    filters: [bySite, { k: "vlan", t: "All VLANs", o: () => [...NET.data.vlans.keys()].sort((a, b) => a - b).map((x) => [x, "VLAN " + x]), is: (e, v) => e.vlan === v }],
    cols: netCols(),
  }, soft);
PAGES.vlan = (args, soft, moved) => {
  const v = NET.data.vlans.get(args[0]);
  if (!v) return void ($("#view").innerHTML = missing("VLAN", args[0], "#/vlans", "All VLANs"));
  const rows = [...v.sites.values()].sort((a, b) => (SITE[a.site] || {}).order - (SITE[b.site] || {}).order);
  if (!soft || moved || !$("#vlanPage")) {
    const open = (e) => e.site === args[1] || (!args[1] && rows.length <= 2);
    $("#view").innerHTML = `<div id="vlanPage">${crumbs('<a href="#/vlans">VLANs</a>', "VLAN " + esc(v.id))}
      <div class="page-h"><h2>VLAN ${esc(v.id)}</h2><p class="lead">${v.use ? esc(v.use) + ". " : ""}${rows.length > 1 ? `At ${rows.length} sites, a network of its own at each.` : `Only at ${esc(siteName(rows[0].site))}.`}</p></div>
      ${rows.map((e) => {
        const free = NET.freeIps(e, 5);
        return `<details class="card vsite" data-site="${esc(e.site)}"${open(e) ? " open" : ""}><summary><b>${esc(siteName(e.site))}</b><span class="mono">${e.net ? esc(e.net.text) : ""}</span><span class="muted">${plural(usedIn(e), "address", "addresses")}, ${plural(e.ports.length, "port")}</span></summary>
          <div class="kv"><div>Site</div><div>${siteLink(e.site)}</div>${e.net ? `<div>Gateway</div><div class="mono">${esc(e.gw || "Not in the IP list")}</div><div>Not in the lists</div><div>${free.length ? `<span class="mono">${free.map(esc).join(", ")}</span>${free.length === 5 ? " and more" : ""}<div class="muted">Ping one before you use it: something may have it that the lists do not know.</div>` : "None left"}</div>` : ""}</div>
          <div class="vhosts"></div>
          ${e.ports.length ? `<h4>Ports in this VLAN</h4><p class="portlist">${e.ports.sort((a, b) => NET.num(a.dev, b.dev) || NET.num(a.p.p, b.p.p)).map((x) => `<a class="mono ${x.p.st === "Active" ? "" : "off"}" title="${esc(x.dev)}, ${esc(NET.blank(x.p.dst) ? "free" : x.p.dst)}" href="${esc(NET.url.port(x.dev, x.p.p).slice(1))}">${esc(shortName(x.dev))} ${esc(x.p.p)}</a>`).join("")}</p><p class="muted small">Grey: free or backup.</p>` : ""}</details>`;
      }).join("")}</div>`;
    const at = args[1] && $(`.vsite[data-site="${CSS.escape(args[1])}"]`);
    if (at) at.scrollIntoView({ block: "start" });
  }
  rows.forEach((e) => {
    const devs = e.devs.length ? plain([{ t: "Device", h: (d) => `<i class="sdot ${NET.devState(d.name)}"></i><b>${devLink(d.name)}</b>` }, { t: "IP", h: (d) => ipText(d.ip) }, { t: "Type", h: (d) => esc(d.kindText) }, { t: "Status", h: (d) => dot(NET.devState(d.name)) }], e.devs, "") : "";
    setHtml($(`.vsite[data-site="${CSS.escape(e.site)}"] .vhosts`), devs + (e.hosts.length ? hostTable(e.hosts, { site: true, vlan: true }) : devs ? "" : '<p class="muted">No address of this VLAN is in the lists.</p>'));
  });
};

/* ---------------------------------------------------------------- help */
PAGES.help = (args, soft) => {
  if (soft && $("#helpPage")) return;
  const q = (t, a, href) => `<li><a href="${href}">${t}</a><span>${a}</span></li>`;
  $("#view").innerHTML = `<div id="helpPage"><div class="page-h"><h2>Help</h2><p class="lead">Press <kbd>Ctrl K</kbd> on any page and type what you know: a name, an address, a cable label, a VLAN number.</p></div>
    <div class="grid2"><div class="card"><h3>Where do I find it?</h3><ul class="where">
      ${q("Is anything wrong now?", "Problems. The number on the left counts what is open.", "#/problems")}
      ${q("Which device or cable caused it?", "Problems, Root cause.", "#/analysis")}
      ${q("A switch died. Which cables do I move?", "Problems, Incidents. The plan opens by itself when a device goes down.", "#/incidents")}
      ${q("What would fail if this device failed?", "Failure test on the map, or the button on the page of the device.", "/3d/?view=failure")}
      ${q("Where does this port go?", "The page of the device: pick the port on its front panel.", "#/devices")}
      ${q("What has this IP address?", "Type it in the search. An address nobody has shows its VLAN and site.", "#/hosts")}
      ${q("Which port is free?", "Cables, Free ports.", "#/cables?show=free")}
      ${q("Which VLAN and gateway does a site use?", "VLANs, then choose the site.", "#/vlans")}
      ${q("Can A reach B?", "Simulator: type a source and a destination. It shows the way, or the device that stops it and why.", "/3d/?view=sim")}
      ${isAdmin() ? q("Who signed in to this computer?", "Its page, at the bottom. People has every account and where it signs in.", "#/people") : ""}
      ${q("What did a device log?", "Its page, Events. Logs has all of them.", "#/logs")}</ul></div>
    <div><div class="card"><h3>What the states mean</h3><dl class="gloss">
      <dt>${dot("up")}</dt><dd>Answers ping.</dd><dt>${dot("down")}</dt><dd>Does not answer, and the way to it is fine. This is the one to repair.</dd>
      <dt>${dot("unreachable")}</dt><dd>Does not answer because something in front of it is down. It comes back with that device.</dd>
      <dt>${dot("unknown")}</dt><dd>Not checked yet, or the source of the check is silent.</dd><dt>${dot("unmonitored")}</dt><dd>Checking is switched off, or it has no address.</dd>
      <dt>${dot("listed")}</dt><dd>Known from the IP list only, such as a virtual machine. NetTwin does not ping it by itself.</dd></dl></div>
    <div class="card"><h3>Words</h3><dl class="gloss">
      <dt>Backup port</dt><dd>Configured to take over from another port, with no cable in it.</dd><dt>KNC</dt><dd>The number on the cable, from the cable list.</dd>
      <dt>MPLS, Private1</dt><dd>The two ways each site reaches the data centers.</dd><dt>U-SW, A-SW</dt><dd>Underlay switch (carries the sites) and access switch (servers and users).</dd>
      <dt>CE</dt><dd>The SD-WAN router of a site.</dd><dt>Demo data</dt><dd>The numbers are made up for trying NetTwin. For the real network set <span class="mono">DEMO_MODE=0</span> on the server.</dd></dl></div>
    <div class="card"><h3>Keys</h3><dl class="gloss"><dt><kbd>Ctrl K</kbd> or <kbd>/</kbd></dt><dd>Search</dd><dt><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd></dt><dd>Choose and open a result</dd><dt><kbd>Ctrl Enter</kbd></dt><dd>Open it in a new tab</dd><dt><kbd>Esc</kbd></dt><dd>Close the search, a sheet or a window</dd></dl></div></div></div></div>`;
};
