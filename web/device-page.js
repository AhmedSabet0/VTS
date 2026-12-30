/* The Devices list and the page of one device: its front panel with the live state of every port,
   where each port goes, the hosts behind it, its events and its settings. Loaded after pages.js. */
"use strict";

/* ---------------------------------------------------------------- the front of a device
   The sockets stand as they do on the metal: the first number on top, the second under it, the
   fibre cages at the right. The lamp over each one is its state now. */
function frontPanel(d, sel) {
  const rj = [], sfp = [], mg = [];
  d.ports.forEach((p) => {
    const m = /^(?:G|Te|T)(\d+)\/(?:(\d+)\/)?(\d+)$/.exec(p.p);
    if (/^(Gi0\/|MGMT)/i.test(p.p)) return mg.push(p); // the management socket stands apart
    (/SFP/.test(p.p) || (m && m[2] === "1") || (d.kind === "switch" && m && +m[3] > 24 && d.ports.length === 28) ? sfp : rj).push(p);
  });
  const sock = (p) => {
    const st = NET.portState(d.name, p.p), n = mg.includes(p) ? "MGT" : (/(\d+)$/.exec(p.p) || [0, "SFP"])[1];
    const goes = NET.blank(p.dst) ? (p.st === "Spare" ? "free" : p.role || "") : p.dst;
    const word = { up: "link up", down: "link down", shut: "shut down", idle: "no link", none: "no reading" }[st];
    return `<a href="#/device/${encodeURIComponent(d.name)}/port/${encodeURIComponent(p.p)}" class="${esc(p.st.toLowerCase())} ${st}${sel === p.p ? " sel" : ""}" title="${esc(p.p)}: ${esc(p.st === "Backup" ? "backup for " + goes : goes)}, ${word}" aria-label="${esc(p.p)}, ${esc(goes)}, ${word}"${sel === p.p ? ' aria-current="true"' : ""}><i></i><b>${esc(n)}</b></a>`;
  };
  const bank = (l, cls) => { let h = ""; for (let i = 0; i < l.length; i += 12) h += `<span class="bank ${cls}${l.length < 5 && cls === "" ? " one" : ""}">${l.slice(i, i + 12).map(sock).join("")}</span>`; return h; };
  return `<div class="fpw"><div class="fp k-${esc(d.kind)} ${esc(NET.devState(d.name))}"><i class="lamps" aria-hidden="true"></i>${bank(rj, "")}${bank(sfp, "sfp")}${bank(mg, "one")}</div></div>`;
}
const FP_LEGEND = `<ul class="fpl"><li class="up">Link up</li><li class="down">Link down</li><li class="backup">Backup port, no cable</li><li class="spare">Free</li><li class="nomatch">No reading</li></ul>`;

/* ---------------------------------------------------------------- the list */
let bulk = false; // an admin gives several devices the same SNMP settings
PAGES.devices = (args, soft) => {
  if (!soft && QUERY.get("snmp") && isAdmin()) { bulk = true; QUERY.delete("snmp"); keepQuery(); }
  const L = (d) => LIVE.devices[d.name] || {};
  const pct = (v) => (v != null ? Math.round(v) + "%" : "");
  const how = (d) => (ME.demo ? "Demo data" : !L(d).snmp ? "Ping" : L(d).snmp_ok ? "Ping and SNMP" : "SNMP does not answer");
  const picked = new Set($$("[data-sel]:checked").map((c) => c.dataset.sel));
  list({
    id: "devices", title: "Devices", one: "device", lead: "Routers, switches and firewalls.", find: "Name or IP",
    rows: () => [...NET.data.devs.values()], text: (d) => `${d.name} ${L(d).ip || d.ip || ""} ${d.model || ""} ${siteName(d.site)}`,
    filters: [bySite,
      { k: "type", t: "All types", o: () => [["router", "Routers"], ["switch", "Switches"], ["fw", "Firewalls"]], is: (d, v) => d.kind === v },
      { k: "status", t: "Any status", o: () => ["up", "down", "unreachable", "unknown", "unmonitored"].map((x) => [x, stLabel[x]]), is: (d, v) => (L(d).status || "unknown") === v }],
    cols: [
      { head: '<input type="checkbox" id="selAll" aria-label="Choose all shown">', h: (d) => `<input type="checkbox" data-sel="${esc(d.name)}" aria-label="Choose ${esc(d.name)}" ${picked.has(d.name) ? "checked" : ""}>`, off: () => !bulk },
      { t: "Device", v: (d) => d.name, h: (d) => `<i class="sdot ${esc(L(d).status || "unknown")}"></i>${riskMark(d.name)}<b>${devLink(d.name)}</b>${L(d).maintenance ? ' <span class="tag">Maintenance</span>' : ""}` },
      { t: "IP", v: (d) => L(d).ip || d.ip, h: (d) => ipText(L(d).ip || d.ip) },
      { t: "Site", v: (d) => siteName(d.site), h: (d) => siteLink(d.site) },
      { t: "Type", v: (d) => d.kindText, h: (d) => esc(d.kindText) },
      { t: "Status", v: (d) => ["down", "unreachable", "unknown", "up", "unmonitored"].indexOf(L(d).status || "unknown"), h: (d) => dot(L(d).status || "unknown") + (L(d).cause ? `<div class="muted">behind ${devLink(L(d).cause)}</div>` : "") },
      { t: "Ping", v: (d) => L(d).rtt, h: (d) => (L(d).rtt != null ? L(d).rtt + " ms" : "") },
      { t: "CPU", v: (d) => L(d).cpu, h: (d) => pct(L(d).cpu) },
      { t: "Memory", v: (d) => L(d).mem, h: (d) => pct(L(d).mem) },
      { t: "Running for", v: (d) => L(d).uptime, h: (d) => (L(d).uptime != null ? fmtDur(L(d).uptime) : "") },
      { t: "Read with", v: how, h: (d) => (/not answer/.test(how(d)) ? `<span class="bad" title="${esc(L(d).snmp_error || "")}">${how(d)}</span>` : esc(how(d))) },
    ],
    tools: !isAdmin() ? "" : bulk ? '<button type="button" class="btn small primary" id="bulkBtn">Set SNMP for the chosen ones</button><button type="button" class="btn small" id="bulkEnd">Cancel</button>' : '<button type="button" class="btn small" id="bulkOn">Set SNMP for several</button>',
    wire: () => {
      if ($("#bulkOn")) $("#bulkOn").onclick = () => { bulk = true; route(); };
      if ($("#bulkEnd")) $("#bulkEnd").onclick = () => { bulk = false; route(); };
      if ($("#bulkBtn")) $("#bulkBtn").onclick = bulkSnmp;
      $("#list thead").onchange = (e) => { if (e.target.id === "selAll") $$("[data-sel]").forEach((c) => (c.checked = e.target.checked)); };
    },
  }, soft);
};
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
  if (!names.length) return toast("Choose devices first. The top box chooses every device shown.");
  modal(`<h2>SNMP for ${names.length} devices</h2><p class="muted">IP addresses are not changed here.</p><form id="bulkForm">${snmpFields()}
    <div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" id="mClose">Cancel</button></div></form>`);
  $("#bulkForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target)); body.names = names;
    await api("/api/devices/bulk-snmp", { method: "POST", body }); bulk = false; closeModal(); toast("Saved. Data comes in with the next SNMP poll."); route();
  };
}

/* ---------------------------------------------------------------- one device */
const DP = { hours: 24, ifNames: [], filter: "", at: 0 };
PAGES.device = async (args, soft, moved) => {
  const [name, what, arg] = args, d = NET.data.devs.get(name);
  if (!d) return void ($("#view").innerHTML = missing("device", name, "#/devices", "All devices"));
  const base = `#/device/${encodeURIComponent(name)}`, port = what === "port" ? arg : null, tab = port ? "" : what || "";
  const row = port && d.ports.find((p) => p.p === port);
  const L = LIVE.devices[name] || {}, st = L.status || "unknown";
  const mine = [...NET.data.cables].filter((c) => c.a.dev === name || c.b.dev === name);
  const hosts = mine.filter((c) => c.type === "host"), links = mine.filter((c) => c.type !== "host");
  const probs = probsOf((p) => String(p.obj).split("|")[0] === name);
  if (!soft || $("#devPage")?.dataset.dev !== name) {
    if ($("#devPage")?.dataset.dev !== name) {
      $("#view").innerHTML = `<div id="devPage" data-dev="${esc(name)}">${crumbs('<a href="#/devices">Devices</a>', siteLink(d.site), esc(name))}
        <div class="page-h"><h2>${esc(name)}</h2><span id="dState"></span><span class="muted">${esc(d.kindText)}</span><span class="grow"></span>
          <button type="button" class="btn small" id="dPing">Ping it now</button><button type="button" class="btn small" id="dDrill">What if it fails?</button><a class="btn small" id="dTest" href="/3d/?view=sim">Test a connection</a><a class="btn small" href="${esc(NET.url.mapDev(name))}">Show in 3D</a></div>
        <p id="dPingOut" role="status" hidden></p><div id="dWhy"></div>
        <div class="card fpc"><div id="dFace"></div><div class="fpfoot">${FP_LEGEND}<span class="muted" id="dHint"></span></div><div id="dPort"></div></div><div id="dTabs"></div><div id="dBody"></div></div>`;
      $("#dDrill").onclick = () => drill(name);
      $("#dPing").onclick = () => pingNow(L.ip || d.ip, $("#dPing"), $("#dPingOut"));
      if (!(L.ip || d.ip)) $("#dPing").remove();
      if (L.ip || d.ip) $("#dTest").href = NET.url.test(L.ip || d.ip);
      DP.filter = ""; DP.ifNames = [];
    }
  }
  setHtml($("#dState"), pill(st));
  const inc = LIVE.incidents.find((i) => i.device === name);
  setHtml($("#dWhy"), (inc ? `<p class="say bad">It went down ${since(inc.started)} ago. ${inc.steps_total ? `<a href="#/incident/${inc.id}">Open its cable plan</a>: ${plural(inc.steps_total - inc.steps_done, "cable")} to move.` : `<a href="#/incident/${inc.id}">Open the incident</a>. No cable can be moved for it, so it has to be repaired.`}</p>` : "") + (L.cause ? `<p class="say bad">Cut off because ${devLink(L.cause)} in front of it is down.</p>` : "") + probs.filter((p) => !/^dev_down/.test(p.key)).slice(0, 3).map((p) => `<p class="say bad">${esc(p.title)}, for ${since(p.started)}</p>`).join(""));
  setHtml($("#dFace"), frontPanel(d, port));
  const quiet = d.ha_peer && st === "up" && !Object.keys(L.ports || {}).length && Object.keys((LIVE.devices[d.ha_peer] || {}).ports || {}).length;
  $("#dHint").textContent = quiet ? `No reading here: the pair answers as one device, with the ports of ${d.ha_peer}, which is active.` : port ? "" : "Pick a port to see where it goes.";
  if (port && !row) setHtml($("#dPort"), `<p class="nomatch">This device has no port ${esc(port)}.</p>`);
  else if (!port) setHtml($("#dPort"), "");
  else portCard(d, row, soft && !moved);
  setHtml($("#dTabs"), tabs(base, tab, [["", "Summary"], ["ports", "Ports", d.ports.length], ["hosts", "Hosts", hosts.length], ["events", "Events", probs.length || null], isAdmin() && ["settings", "Settings"]]));
  const body = $("#dBody"), fresh = body._tab !== tab;
  body._tab = tab;
  if (tab === "ports") portsTab(d, body, fresh);
  else if (tab === "hosts") setHtml(body, plain([
      { t: "Port", h: (c) => portLink(c.a.dev, c.a.port, true) },
      ...hostCols({ site: true }).filter((c) => (!c.off || !c.off()) && c.t !== "Connected to").map((c) => ({ t: c.t, h: (x) => { const h = NET.data.byKey.get(x.b.host); return h ? c.h(h) : c.t === "Host" ? esc(x.b.name) : ""; } })),
      { t: "Cable", h: (c) => esc(c.label || (c.knc ? "KNC " + c.knc : "")) },
    ], hosts.sort((a, b) => NET.num(a.a.port, b.a.port)), "No host is plugged into this device."));
  else if (tab === "events") { if (fresh || Date.now() - DP.at > 20000) deviceEvents(d, body, probs); }
  else if (tab === "settings") { if (fresh) deviceSettings(d, body); }
  else {
    if (fresh) {
      body._h = null;
      body.innerHTML = `<div class="grid2"><div class="card" id="dNow"><h3>Now</h3><div id="devLive" class="kv"></div></div>
        <div class="card"><div class="ov-h"><h3>Ping, CPU and memory</h3><span class="seg">${[[24, "24 h"], [168, "7 days"], [720, "30 days"]].map(([h, t]) => `<button type="button" data-h="${h}" class="${DP.hours === h ? "on" : ""}">${t}</button>`).join("")}</span></div>
          <h4>Ping, ms</h4><svg class="chart" id="chRtt" role="img" aria-label="Ping over time"></svg><h4><span class="k1">CPU</span> and <span class="k2">memory</span>, %</h4><svg class="chart" id="chCpu" role="img" aria-label="CPU and memory over time"></svg></div></div>
        <div class="card"><h3>Connected devices</h3><div id="dLinks"></div></div>`;
      const draw = () => { chart($("#chRtt"), [name], ["rtt"]); chart($("#chCpu"), [name, name], ["cpu", "mem"]); };
      $$("#dBody [data-h]").forEach((b) => (b.onclick = () => { DP.hours = +b.dataset.h; $$("#dBody [data-h]").forEach((x) => x.classList.toggle("on", x === b)); draw(); }));
      draw();
      ZBX.sheet(name, $("#dNow"), $("#devLive"));
    }
    setHtml($("#devLive"), nowHtml(d, L));
    setHtml($("#dLinks"), links.length ? links.sort((a, b) => NET.num(near(a, name).port, near(b, name).port)).map((c) => cableLine(c, { dev: name, port: near(c, name).port })).join("") : '<p class="muted">No cable leads to another device.</p>');
  }
};
const near = (c, name) => (c.a.dev === name ? c.a : c.b);

function nowHtml(d, L) {
  const st = L.status || "unknown", none = '<span class="muted">No reading</span>';
  // a member of a stack can be down while the stack still answers on the address they share
  if (st === "down" || st === "unreachable")
    return [["Status", dot(st)], ["IP", ipText(L.ip || d.ip)], ["Ping", st === "down" && d.stack && L.rtt != null ? "The stack still answers on this address, through its other member" : "No answer"], ["Last answer", st === "down" && d.stack && L.rtt != null ? "" : L.last_seen ? `${since(L.last_seen)} ago` : none], ["Site", siteLink(d.site)], ["Model", esc(d.model || "")],
      d.stack && ["Stack with", TOPO.devices.filter((x) => x.stack === d.stack && x.name !== d.name).map((x) => devLink(x.name)).join(", ")], d.ha_peer && ["HA partner", devLink(d.ha_peer)]].filter((x) => x && x[1]).map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join("");
  const read = ME.demo ? "Demo data" : !L.snmp ? `Ping only${isAdmin() ? `. ${to(`#/device/${encodeURIComponent(d.name)}/settings`, "Set up SNMP")} for CPU, memory and ports` : ""}` : L.snmp_ok ? `Ping and SNMP v${esc(L.snmp)}, ${plural(L.ports_matched || 0, "port")} read` : `<span class="err">SNMP does not answer: ${esc(L.snmp_error || "no data")}</span>`;
  return [["Status", dot(st) + (L.maintenance ? ' <span class="tag">Maintenance, no alerts</span>' : "")], ["IP", ipText(L.ip || d.ip)], ["Ping", L.rtt != null ? `${L.rtt} ms${L.loss ? `, ${L.loss}% lost` : ""}` : none], ["CPU", L.cpu != null ? Math.round(L.cpu) + "%" : none], ["Memory", L.mem != null ? Math.round(L.mem) + "%" : none],
    ["Running for", L.uptime != null ? fmtDur(L.uptime) : none], ["Last answer", L.last_seen ? `${since(L.last_seen)} ago` : none], ["Read with", read], ["Site", siteLink(d.site)], ["Model", esc(d.model || "")],
    d.stack && ["Stack with", TOPO.devices.filter((x) => x.stack === d.stack && x.name !== d.name).map((x) => devLink(x.name)).join(", ")], d.ha_peer && ["HA partner", devLink(d.ha_peer) + (L.ha_sync === false ? ' <span class="err">out of sync</span>' : "")], L.sysname && L.sysname !== d.name && ["Calls itself", esc(L.sysname)]]
    .filter((x) => x && x[1]).map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join("");
}

/* the port that was picked: the cable from end to end, then everything known about the port */
function portCard(d, p, soft) {
  const key = `${d.name}|${p.p}`, c = NET.data.ofPort.get(key), l = NET.portLive(d.name, p.p), st = NET.portState(d.name, p.p);
  const takes = NET.data.standby.get(key), now = NET.data.primary.get(key);
  const word = { up: "Link up", down: "Link down", shut: "Shut down on the device", idle: "No link, as expected", none: "No reading" }[st];
  const kv = [["Speed", l && l.speed && st === "up" ? (l.speed >= 1000 ? l.speed / 1000 + " Gb/s" : l.speed + " Mb/s") : ""],
    ["Traffic", l && l.in_bps != null && st === "up" ? `${fmtBps(l.in_bps)} in, ${fmtBps(l.out_bps)} out${l.util != null ? `, ${l.util}% of the port` : ""}` : ""], ["Errors", l && l.err_rate ? `<span class="err">${l.err_rate} a minute</span>` : ""],
    ["Purpose", esc(p.role && p.role !== "Spare" ? p.role : "")], ["VLAN", vlanLink(p.vlan, d.site)], ["Cable", esc([p.label, p.knc && "KNC " + p.knc].filter(Boolean).join(", "))], ["Cable type", esc(p.link || "")],
    ["If this device fails", takes ? `Move the cable to ${portLink(takes.dev, takes.port)}` : p.st === "Active" && !NET.blank(p.dst) ? '<span class="muted">No backup port is planned for it</span>' : ""],
    ["Takes over from", now ? portLink(now.dev, now.port) : ""], ["Note", esc(p.note || "")], ["Name on the device", l && l.ifName && l.ifName !== p.p ? `<span class="mono">${esc(l.ifName)}</span>` : ""]].filter((x) => x[1]);
  const box = $("#dPort");
  if (!soft || box._p !== key) {
    box._p = key; box._h = null;
    box.innerHTML = `<div class="pcard"><div class="pc-h"><h3 class="mono">${esc(p.p)}</h3><span class="pill ${p.st === "Active" ? st : p.st.toLowerCase()}">${p.st === "Active" ? word : p.st === "Backup" ? "Backup port" : "Free port"}</span><span class="grow"></span><a class="btn small" href="${esc(NET.url.mapPort(d.name, p.p))}">Follow it in 3D</a><a class="btn small ghost" href="#/device/${encodeURIComponent(d.name)}">Close</a></div><div id="pcLine"></div><div class="pc-b"><div class="kv" id="pcKv"></div><div id="pcChart"></div></div></div>`;
    if (l && l.in_bps != null) {
      $("#pcChart").innerHTML = `<h4>Traffic, last 24 h: <span class="k1">in</span> and <span class="k2">out</span></h4><svg class="chart" id="chPort" role="img" aria-label="Traffic of the port over 24 hours"></svg>`;
      chart($("#chPort"), [key, key], ["in_bps", "out_bps"], fmtBps, 24);
    }
  }
  setHtml($("#pcLine"), c || p.st === "Backup" ? cableLine(c, { dev: d.name, port: p.p }) : "");
  setHtml($("#pcKv"), kv.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join(""));
}

/* every port in a table */
function portsTab(d, body, fresh) {
  const kinds = [["", "All"], ["Active", "Connected"], ["Backup", "Backup"], ["Spare", "Free"], ["bad", "Link down"]];
  const is = (p, k) => !k || (k === "bad" ? ["down", "shut"].includes(NET.portState(d.name, p.p)) && p.st === "Active" : p.st === k);
  if (fresh) {
    body._h = null;
    body.innerHTML = `<div class="bar"><span class="seg" id="pSeg"></span></div><div id="pTab"></div>`;
    $("#pSeg").onclick = (e) => { const b = e.target.closest("[data-k]"); if (b) { DP.filter = b.dataset.k; portsTab(d, body); } };
  }
  setHtml($("#pSeg"), kinds.map(([k, t]) => `<button type="button" data-k="${k}" class="${DP.filter === k ? "on" : ""}">${t} ${d.ports.filter((p) => is(p, k)).length}</button>`).join(""));
  const goes = (p) => { const c = NET.data.ofPort.get(`${d.name}|${p.p}`); if (c) return endLink(near(c, d.name) === c.a ? c.b : c.a); const n = NET.data.primary.get(`${d.name}|${p.p}`); return NET.blank(p.dst) ? `<span class="muted">${esc(p.st === "Spare" ? (p.role && p.role !== "Spare" ? `Free, set aside for ${p.role}` : "Free") : p.role || "")}</span>` : `${esc(p.dst)}${n ? ` <span class="muted">takes over from ${portLink(n.dev, n.port, n.dev === d.name)}</span>` : ""}`; };
  const word = { up: "Up", down: "Down", shut: "Shut down", idle: "No link", none: "No reading" };
  setHtml($("#pTab"), plain([
    { t: "Port", h: (p) => `<i class="sdot ${NET.portState(d.name, p.p)}"></i><b>${portLink(d.name, p.p, true)}</b>` },
    { t: "Goes to", h: goes }, { t: "VLAN", h: (p) => vlanLink(p.vlan, d.site) },
    { t: "Cable", h: (p) => esc([p.label, p.knc && "KNC " + p.knc].filter(Boolean).join(", ")) },
    { t: "Kind", h: (p) => ({ Active: "Connected", Backup: "Backup", Spare: "Free" })[p.st] || esc(p.st) },
    { t: "Link", h: (p) => { const s = NET.portState(d.name, p.p); return `<span class="${s === "down" ? "bad" : s === "up" ? "" : "muted"}">${word[s]}</span>`; } },
    { t: "In / out", h: (p) => { const l = NET.portLive(d.name, p.p); return l && l.in_bps != null && l.oper === "up" ? `${fmtBps(l.in_bps)} / ${fmtBps(l.out_bps)}` : ""; } },
  ], d.ports.filter((p) => is(p, DP.filter)), "No port of this kind."));
}

async function deviceEvents(d, body, probs) {
  DP.at = Date.now();
  const [logs, old] = await Promise.all([api(`/api/logs?device=${encodeURIComponent(d.name)}&minutes=10080&limit=60`).catch(() => []), api("/api/problems?active=0&limit=500").catch(() => [])]);
  if (ROUTE !== "device" || ARGS[0] !== d.name || ARGS[1] !== "events") return;
  setHtml(body, eventsHtml(probs.concat(LIVE.problems.filter((p) => p.suppressed_by && String(p.obj).split("|")[0] === d.name)), ZBX.now.problems.filter((p) => p.objs.some((o) => o.key === d.name)), old.filter((p) => p.ended && String(p.obj).split("|")[0] === d.name), logs, `#/logs?device=${encodeURIComponent(d.name)}`));
}

async function deviceSettings(d, body) {
  body._h = null;
  body.innerHTML = '<p class="muted">Loading…</p>';
  const rec = (await api("/api/devices")).find((x) => x.name === d.name) || {}, c = rec.cfg || {}, name = d.name;
  if (ROUTE !== "device" || ARGS[1] !== "settings") return;
  body.innerHTML = `<form id="devForm"><div class="grid2"><div class="card"><h3>How NetTwin reads this device</h3>
      <div class="form-row"><label>Management IP<input name="ip" value="${esc(c.ip || "")}" class="mono"></label></div>
      <div class="form-row"><label class="st"><input type="checkbox" name="enabled" ${c.enabled ? "checked" : ""}> Check this device</label>
        <label class="st"><input type="checkbox" name="maintenance" ${c.maintenance ? "checked" : ""}> Under maintenance, send no alerts</label></div>
      ${snmpFields(c)}<div class="form-row"><button class="btn primary">Save</button><button type="button" class="btn" id="testSnmp">Test SNMP</button></div><div id="testOut" role="status"></div></div>
    <div class="card"><h3>Port names on the device</h3><p class="muted">Only for a port that shows “No reading”: type the name the device gives it (ifName), then Save. Test SNMP fills in the names to choose from.</p>
      <div class="ovr"><table class="mini" id="ovrTab"></table></div></div></div></form>`;
  const names = () => {
    const L = LIVE.devices[name] || {};
    $("#ovrTab").innerHTML = `<tr><th>Port</th><th>Read as</th><th>Use this name</th></tr>` + d.ports.map((p) => `<tr><td class="mono">${esc(p.p)}</td><td class="mono muted">${esc(((L.ports || {})[p.p] || {}).ifName || "No reading")}</td><td><input class="mono" list="ifl" aria-label="Name of ${esc(p.p)} on the device" data-ovr="${esc(p.p)}" value="${esc((c.port_overrides || {})[p.p] || "")}"></td></tr>`).join("") + `<datalist id="ifl">${DP.ifNames.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>`;
  };
  names();
  const f = $("#devForm"); setSnmpForm(f, c);
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(f));
    b.enabled = f.elements.enabled.checked; b.maintenance = f.elements.maintenance.checked;
    b.port_overrides = Object.fromEntries($$("[data-ovr]").map((i) => [i.dataset.ovr, i.value.trim()]));
    try { await api(`/api/devices/${encodeURIComponent(name)}`, { method: "PUT", body: b }); toast("Saved"); } catch (err) { toast(err.message); }
  };
  $("#testSnmp").onclick = async () => {
    $("#testOut").innerHTML = '<p class="muted">Asking the device…</p>';
    try {
      const r = await api(`/api/devices/${encodeURIComponent(name)}/test-snmp`, { method: "POST" });
      $("#testOut").innerHTML = r.ok ? `<p class="say good">It answers: ${esc(r.sysName || "")}, ${plural(r.interfaces, "interface")}, ${plural(r.matched, "port")} recognised.${r.unmatched.length ? ` Not recognised: ${esc(r.unmatched.join(", "))}.` : ""}</p><p class="muted">${esc((r.sysDescr || "").slice(0, 120))}</p>` : `<p class="say bad">${esc(r.error)}</p>`;
      DP.ifNames = r.if_names || []; names();
    } catch (err) { $("#testOut").innerHTML = `<p class="say bad">${esc(err.message)}</p>`; }
  };
}

async function chart(svg, objs, metrics, fmt = (v) => (Math.round(v * 10) / 10).toString(), hours = DP.hours) {
  const series = await Promise.all(objs.map((o, i) => api(`/api/history?obj=${encodeURIComponent(o)}&metric=${metrics[i]}&hours=${hours}`).catch(() => ({ points: [] }))));
  if (!svg.isConnected) return;
  const W = svg.clientWidth || 500, H = 120, L = 58, B = 18;
  const pts = series.map((s) => s.points.map((p) => [new Date(p[0]).getTime(), p[1]]));
  const all = pts.flat();
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  if (all.length < 2) { svg.innerHTML = `<text x="0" y="24">Not enough readings yet. They are added as NetTwin runs.</text>`; return; }
  const t0 = Math.min(...all.map((p) => p[0])), t1 = Math.max(...all.map((p) => p[0]));
  const vmax = Math.max(1, ...all.map((p) => p[1])) * 1.1;
  const x = (t) => L + (W - L - 8) * (t - t0) / Math.max(1, t1 - t0), y = (v) => H - B - (H - B - 8) * v / vmax;
  const when = (t) => new Date(t).toLocaleString([], hours > 24 ? { month: "short", day: "numeric" } : { hour: "2-digit", minute: "2-digit" });
  let h = `<line x1="${L}" y1="${H - B}" x2="${W - 8}" y2="${H - B}"/><text x="0" y="14">${esc(fmt(vmax))}</text><text x="0" y="${H - B}">0</text>
    <text x="${L}" y="${H - 3}">${when(t0)}</text><text x="${W - 8}" y="${H - 3}" text-anchor="end">${when(t1)}</text>`;
  pts.forEach((p, i) => { if (p.length) h += `<path class="${i ? "l2" : "l"}" d="M ${p.map((q) => `${x(q[0]).toFixed(1)} ${y(q[1]).toFixed(1)}`).join(" L ")}"/>`; });
  svg.innerHTML = h;
}
