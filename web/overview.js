/* Overview: the network's state on one screen. Loaded after app.js and analysis.js. */
"use strict";

const OV = { sdwan: null, logs: [], hist: null, at: 0, geo: null };

/* The canal positions are network data, so they come from behind the login like the 3D page's files */
function ovScript(src) {
  return new Promise((ok, bad) => {
    const s = document.createElement("script");
    s.src = src; s.onload = ok; s.onerror = () => bad(new Error(src));
    document.head.append(s);
  });
}
async function ovGeo() {
  if (OV.geo) return OV.geo;
  await Promise.all([ovScript("/3d/data/geo-sites.js"), ovScript("/3d/data/canal.js")]);
  const info = await api("/api/map/info").catch(() => ({ sites: {} }));
  const km = window.CANAL.km;                       // [km, lon, lat], north to south
  const kmOf = (lat) => {
    if (lat >= km[0][2]) return 0;
    for (let i = 1; i < km.length; i++)
      if (lat >= km[i][2]) return km[i - 1][0] + (km[i][0] - km[i - 1][0]) * (km[i - 1][2] - lat) / (km[i - 1][2] - km[i][2]);
    return 160;
  };
  OV.geo = {};
  for (const [k, g] of Object.entries(window.VTS_GEO_SITES)) {
    const p = (info.sites || {})[k] || g;
    OV.geo[k] = { km: g.km != null && !(info.sites || {})[k] ? g.km : kmOf(p.lat), east: g.bank === "E", radar: !!g.radar };
  }
  return OV.geo;
}

/* one word for a site: ok, warn (a host is down), bad (a device is down), none (nothing monitored) */
function siteState(key) {
  let known = 0, bad = [], cut = 0, hosts = 0;
  for (const d of TOPO.devices) if (d.site === key) {
    const s = (LIVE.devices[d.name] || {}).status;
    if (!s || s === "unmonitored" || s === "unknown") continue;
    known++; if (s !== "up") bad.push(d.name); if (s === "unreachable") cut++;
  }
  for (const h of TOPO.hosts) if (h.site === key && (LIVE.hosts[h.key] || {}).status === "down") hosts++;
  return { st: bad.length ? "bad" : hosts ? "warn" : known ? "ok" : "none", bad, cut, hosts };
}

/* the canal as a straight line, Port Said on the left: east bank above, west bank below */
function canalStrip() {
  const W = 1200, L = 46, R = 26, Y = 92, X = (km) => L + (W - L - R) * Math.max(0, Math.min(162, km)) / 162;
  const wide = (s, dc) => Math.ceil(s.length * (dc ? 7.1 : 6.3)) + 8;
  const put = (list, levels) => {                    // the nearest free level for each label
    const used = levels.map(() => []);
    for (const s of list) {
      const w = wide(s.name, s.dc);
      const x0 = Math.max(4, Math.min(W - w - 4, s.x - w / 2));
      let l = used.findIndex((u) => u.every(([a, b]) => x0 > b + 8 || x0 + w < a - 8));
      if (l < 0) l = levels.length - 1;
      used[l].push([x0, x0 + w]); s.tx = x0 + w / 2; s.ty = levels[l];
    }
  };
  const all = TOPO.sites.filter((s) => OV.geo[s.key]).map((s) => {
    const g = OV.geo[s.key];
    return { key: s.key, name: s.name, ...g, x: X(g.km), dc: s.kind === "dc" || s.kind === "cc", ...siteState(s.key) };
  }).sort((a, b) => a.km - b.km);
  const east = all.filter((s) => s.radar && s.east), west = all.filter((s) => s.radar && !s.east), land = all.filter((s) => !s.radar);
  put(east, [50, 32, 14]); put(west, [132, 150, 168]);
  // buildings stand on a row of their own, spread so that no two share a spot
  land.sort((a, b) => a.x - b.x).forEach((s, i) => { s.bx = s.x; });
  for (let n = 0; n < 40; n++) for (let i = 1; i < land.length; i++) {
    const a = land[i - 1], b = land[i], need = (wide(a.name, a.dc) + wide(b.name, b.dc)) / 2 + 16, gap = b.bx - a.bx;
    if (gap < need) { const m = (need - gap) / 2; a.bx -= m; b.bx += m; }
  }
  const lo = Math.min(...land.map((s) => s.bx - wide(s.name, s.dc) / 2)), hi = Math.max(...land.map((s) => s.bx + wide(s.name, s.dc) / 2));
  if (lo < 4) land.forEach((s) => { if (s.bx < W / 2) s.bx += 4 - lo; });
  if (hi > W - 4) land.forEach((s) => { if (s.bx > W / 2) s.bx -= hi - W + 4; });
  const tip = (s) => s.risks && !s.bad.length ? `${s.risks} risk${s.risks > 1 ? "s" : ""} from Zabbix` : s.st === "bad" ? `${s.bad.length} device${s.bad.length > 1 ? "s" : ""} down` : s.st === "warn" ? `${s.hosts} host${s.hosts > 1 ? "s" : ""} down` : s.st === "ok" ? "all up" : "no live data";
  const node = (s, shape, text) => `<a class="s ${s.st}" href="#/site/${encodeURIComponent(s.key)}" aria-label="${esc(s.name)}, ${tip(s)}"><title>${esc(s.name)}: ${tip(s)}</title>${shape}${text}</a>`;
  return `<svg viewBox="0 0 ${W} 232" role="group" aria-label="Sites along the canal, Port Said to Suez">
    <path class="lake" d="M${X(76)} ${Y + 3}c4 14 26 16 34 0zM${X(97)} ${Y - 4}c26 -20 90 -22 ${X(121) - X(97)} 0l0 8c-40 22 -96 26 -${X(121) - X(97)} 0zM${X(121)} ${Y - 4}c18 -8 60 -10 ${X(134) - X(121)} 0l0 8c-24 9 -60 10 -${X(134) - X(121)} 0z"/>
    <path class="water" stroke-width="9" d="M${X(0) - 14} ${Y}H${X(162) + 8}"/><path class="water" stroke-width="5" d="M${X(60)} ${Y}c10 -13 20 -13 34 -13H${X(90)}c16 0 24 4 32 13"/>
    ${Array.from({ length: 17 }, (_, i) => i * 10).map((k) => `<path class="tick" d="M${X(k)} ${Y - 3}v6"/>`).join("")}
    ${[20, 40, 60, 80, 100, 120, 140].map((k) => `<text class="km" x="${X(k)}" y="${Y - 21}">km ${k}</text>`).join("")}
    ${east.concat(west).map((s) => `<path class="stem" d="M${s.x} ${Y + (s.east ? -8 : 8)}L${s.tx === s.x ? s.x : s.x} ${s.ty + (s.east ? 5 : -12)}"/>`).join("")}
    ${land.map((s) => `<path class="stem" d="M${s.x} ${Y + 8}V178L${s.bx} 196"/>`).join("")}
    ${east.concat(west).map((s) => node(s, `<circle cx="${s.x}" cy="${Y}" r="7"/>`, `<text x="${s.tx}" y="${s.ty}" text-anchor="middle">${esc(s.name)}</text>`)).join("")}
    ${land.map((s) => node(s, `<rect x="${s.bx - 8}" y="194" width="16" height="16" rx="4"/>`, `<text x="${s.bx}" y="226" text-anchor="middle" class="${s.dc ? "dc" : ""}">${esc(s.name)}</text>`)).join("")}</svg>`;
}

const problemHref = (p) => {
  const [d, port] = String(p.obj || "").split("|"), h = NET.data.byKey.get(String(p.key || "").replace(/^host_down:/, ""));
  return (NET.data.devs.has(d) ? (port ? NET.url.port(d, port) : NET.url.dev(d)) : h ? NET.url.host(h.key) : "/#/problems").slice(1);
};

/* the two transports of every branch, worst first */
function wanRows() {
  const rows = new Map();
  for (const L of TOPO.links) {
    const m = /^(MPLS|Private1) Uplink/i.exec(L.role || "");
    if (!m) continue;
    const ce = /-CE\d*$/.test(L.a) ? L.a : L.b, site = DEV[ce].site;
    if (SITE[site].kind === "dc") continue;
    const r = rows.get(site) || rows.set(site, { site, ce, MPLS: null, Private1: null }).get(site);
    r[/mpls/i.test(m[1]) ? "MPLS" : "Private1"] = linkState(L) || "unknown";
  }
  for (const t of (OV.sdwan && OV.sdwan.tunnels) || []) {
    const r = [...rows.values()].find((x) => x.ce === t.a);
    if (!r || t.latency == null) continue;
    const k = t.color_a === "mpls" ? "ms_MPLS" : "ms_Private1";
    if (t.state === "up") r[k] = Math.min(r[k] ?? 1e9, t.latency);
    r.loss = Math.max(r.loss || 0, t.loss || 0);
  }
  const bad = (r) => (r.MPLS === "down") + (r.Private1 === "down");
  return [...rows.values()].sort((a, b) => bad(b) - bad(a) || (b.loss || 0) - (a.loss || 0) || SITE[a.site].order - SITE[b.site].order);
}

function headline(sites, open) {
  const bad = sites.filter((s) => s.st === "bad"), warn = sites.filter((s) => s.st === "warn");
  const names = (l) => l.length > 2 ? `${l.length} sites` : l.map((s) => siteName(s.key)).join(" and ");
  if (bad.length) {
    const cut = bad.reduce((a, s) => a + s.cut, 0), n = bad.reduce((a, s) => a + s.bad.length, 0) - cut;
    return `${n} device${n === 1 ? "" : "s"} down${cut ? `, ${cut} cut off` : ""}: ${names(bad)}`;
  }
  if (warn.length) { const n = warn.reduce((a, s) => a + s.hosts, 0); return `${n} host${n > 1 ? "s" : ""} not answering at ${names(warn)}`; }
  return open ? `All devices are up, ${open} problem${open > 1 ? "s" : ""} open` : "Every monitored device is up";
}

function renderOverview() {
  if (!OV.geo) {
    $("#view").innerHTML = `<p class="muted">Loading…</p>`;
    ovGeo().then(() => ROUTE === "overview" && renderOverview()).catch((e) => ($("#view").innerHTML = `<p class="err">The overview could not be loaded: ${esc(e.message)}</p>`));
    return;
  }
  if (Date.now() - OV.at > 20000) {                  // slower data than the live feed
    OV.at = Date.now();
    Promise.all([api("/api/sdwan").catch(() => null), api("/api/logs?minutes=1440&limit=8").catch(() => []), api("/api/problems?active=0&limit=500").catch(() => [])])
      .then(([w, l, h]) => { OV.sdwan = w; OV.logs = l; OV.hist = h; if (ROUTE === "overview") renderOverview(); });
  }
  const devs = Object.entries(LIVE.devices).map(([name, d]) => ({ name, ...d })), mon = devs.filter((d) => d.status !== "unmonitored" && d.status !== "unknown");
  const up = mon.filter((d) => d.status === "up"), hosts = Object.values(LIVE.hosts).filter((h) => h.status === "up" || h.status === "down");
  const hup = hosts.filter((h) => h.status === "up").length;
  const sites = TOPO.sites.map((s) => ({ key: s.key, ...siteState(s.key) })).filter((s) => s.st !== "none"), sok = sites.filter((s) => s.st === "ok").length;
  const probs = LIVE.problems.filter((p) => !p.suppressed_by);
  const rtts = up.filter((d) => d.rtt != null), avg = rtts.length ? rtts.reduce((a, d) => a + d.rtt, 0) / rtts.length : null;
  const kpi = (href, a, b, label, bad) => `<a href="${href}" class="${bad ? "bad" : ""}"><b>${a}${b != null ? `<i> / ${b}</i>` : ""}</b>${label}</a>`;
  const top = (key, list) => list.filter((d) => d[key] != null).sort((a, b) => b[key] - a[key]).slice(0, 8);
  const T = (((LIVE || {}).settings || {}).thresholds) || { latency_ms: 150, cpu_pct: 90 };
  const bars = (key, unit, max, warn, crit) => top(key, up).map((d) => `<a href="#/device/${encodeURIComponent(d.name)}"><span>${esc(d.name)}</span><i class="${d[key] >= crit ? "crit" : d[key] >= warn ? "hot" : ""}" style="--w:${Math.min(100, (100 * d[key]) / max).toFixed(1)}%"></i><em>${Math.round(d[key] * 10) / 10}${unit}</em></a>`).join("") || `<p class="muted">No data yet.</p>`;
  const slow = top("rtt", up), last = (OV.hist || []).filter((p) => p.ended).sort((a, b) => new Date(b.ended) - new Date(a.ended))[0];
  const wan = wanRows(), wanUp = wan.reduce((n, r) => n + (r.MPLS !== "down") + (r.Private1 !== "down"), 0), all = OV.allWan;
  const wcell = (r, k, c) => r[k] == null ? '<span class="muted">none</span>' : `<span class="p ${r[k] === "down" ? "down" : ""}" style="--c:${c}">${r[k] === "down" ? "Down" : r["ms_" + k] != null ? Math.round(r["ms_" + k]) + " ms" : "Up"}</span>`;
  const y = scrollY;
  $("#view").innerHTML = `<div class="ov-top"><h2>${esc(headline(sites, probs.length))}<small>${esc(new Date(LIVE.time).toLocaleString([], { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }))}</small></h2>
      <div class="ov-kpi">${kpi("#/sites", sok, sites.length, "Sites healthy", sok < sites.length)}${kpi("#/devices", up.length, mon.length, "Devices up", up.length < mon.length)}
        ${kpi("#/hosts", hup, hosts.length, "Hosts answering", hup < hosts.length)}${kpi("#/problems", probs.length, null, "Active problems", probs.length)}${avg != null ? kpi("#/devices", (Math.round(avg * 10) / 10) + '<i> ms</i>', null, "Average latency") : ""}</div></div>
    <nav class="tasks" aria-label="Common tasks"><button type="button" id="ovFind">Find a device, IP or cable</button><a href="/3d/?view=sim">Test a connection</a><a href="/3d/?view=failure">See what fails if a device goes down</a><a href="#/cables?show=free">Find a free port</a><a href="#/vlans">Look up a VLAN or subnet</a></nav>
    <div class="card ov-canal"><div class="ov-h"><h3>Sites along the canal</h3><span class="muted">East bank above, west bank below. Pick a site to open it.</span><a href="/3d/">Open the map</a></div>${canalStrip()}</div>
    <div class="ov-grid"><div>
      <div class="card"><div class="ov-h"><h3>Active problems</h3><a href="#/problems">All problems</a></div>
        ${probs.length ? `<div class="ov-list">${probs.slice(0, 8).map((p) => `<a href="${esc(problemHref(p))}"><span><i class="sev ${esc(p.severity)}">${esc(p.severity)}</i></span><span>${esc(p.title)} <em>${esc(siteName(p.site))}</em></span><em>${since(p.started)}</em></a>`).join("")}</div>`
          : `<p class="ov-none">${ZBX.now.problems.length ? "NetTwin's own checks find nothing wrong." : "Nothing is wrong right now."}${last ? ` The last problem ended ${since(last.ended)} ago: ${esc(last.title)}.` : ""}</p>`}</div>
      <div class="card"><div class="ov-h"><h3>Slowest to answer</h3><span class="muted">Ping</span></div><div class="ov-bars">${bars("rtt", " ms", Math.max(20, slow.length ? slow[0].rtt : 0), T.latency_ms * 0.6, T.latency_ms)}</div></div>
      <div class="card"><div class="ov-h"><h3>Latest events</h3><a href="#/logs">All logs</a></div>
        ${OV.logs.length ? `<div class="ov-list">${OV.logs.map((e) => `<div><em>${fmtClock(e.ts)}</em><span>${esc(e.msg)}</span><em>${e.device ? devLink(e.device) : esc(e.src)}</em></div>`).join("")}</div>` : `<p class="muted">No syslog or trap in the last 24 hours.</p>`}</div>
    </div><div>
      <div class="card"><div class="ov-h"><h3>WAN links</h3><span class="muted">${wanUp} of ${wan.length * 2} up</span></div>
        <table class="ov-wan"><tr><th>Site</th><th>MPLS</th><th>Private1</th><th>Loss</th></tr>${wan.slice(0, all ? 99 : 7).map((r) => `<tr><td>${siteLink(r.site)}</td><td>${wcell(r, "MPLS", "#d98200")}</td><td>${wcell(r, "Private1", "#7a4fc0")}</td><td>${r.loss != null ? (Math.round(r.loss * 10) / 10) + "%" : ""}</td></tr>`).join("")}</table>
        ${wan.length > 7 ? `<button type="button" class="btn small" id="ovWan" style="margin-top:8px">${all ? "Show fewer" : `Show all ${wan.length} sites`}</button>` : ""}</div>
      <div class="card"><div class="ov-h"><h3>Busiest devices</h3><span class="muted">CPU</span></div><div class="ov-bars">${bars("cpu", "%", 100, 70, 90)}</div></div>
    </div></div>`;
  $("#ovFind").onclick = () => FIND.open();
  if ($("#ovWan")) $("#ovWan").onclick = () => { OV.allWan = !OV.allWan; renderOverview(); };
  scrollTo(0, y);
}

const _routeOv = route;
route = function (soft) {
  _routeOv(soft);
  if (ROUTE === "overview" || ROUTE === "password") {
    const pw = ROUTE === "password";
    ROUTE = "overview";
    renderOverview();
    if (pw) { history.replaceState(null, "", "#/overview"); passwordDialog(); }
  }
};
