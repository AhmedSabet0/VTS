/* People: the accounts of the Active Directory, where each one signs in, and the card on the page of
   a computer that says who used it. Administrators only. The data comes from app/people.py. */
"use strict";

const PP = { data: null, at: 0, one: null, act: null, days: 14, show: "main" };
const personHref = (id) => `#/person/${encodeURIComponent(id)}`;
const personLink = (id, name) => (id ? `<a href="${personHref(id)}">${esc(name || id)}</a>` : esc(name || ""));
const placeLink = (e) => {
  const k = e.host_key;
  if (k && NET.data.byKey.get(k)) return hostLink(NET.data.byKey.get(k));
  return k && NET.data.devs.has(k) ? devLink(k) : esc(e.host || e.ip || "an unknown computer");
};
const clockOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const dayKey = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
const dayName = (iso) => {
  const d = new Date(iso), t = new Date(), y = new Date(Date.now() - 864e5);
  return dayKey(d) === dayKey(t) ? "Today" : dayKey(d) === dayKey(y) ? "Yesterday" : d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
};
const when = (iso) => (dayKey(iso) === dayKey(new Date()) ? clockOf(iso) : new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));
const VIA = { rdp: "over Remote Desktop", cached: "with the password the computer remembered; no domain controller was asked", ssh: "over SSH", telnet: "over Telnet", https: "in the browser", http: "in the browser", network: "over the network", ntlm: "over the network" };

/* one event in words. o.who / o.host: say who, or where, when the page is not about that one already */
function sayEvent(e, o = {}) {
  const at = o.host ? ` ${e.src === "dev" ? "to" : "at"} ${placeLink(e)}` : "", from = e.frm ? ` from ${esc(e.frm)}` : "", via = VIA[e.via] ? ` ${VIA[e.via]}` : "";
  const sub = [];
  let t;
  if (e.kind === "in") {
    t = `Signed in${at}${via}${from}`;
    if (e.end) sub.push(`Until ${when(e.end)}, ${fmtDur((new Date(e.end) - new Date(e.ts)) / 1000)}`);
    else if (e.open) sub.push("Still signed in");
    else if (e.off_by) sub.push(`No sign-out was written. The computer started again at ${when(e.off_by)}`);
    else if (e.src === "dc") sub.push("Seen by the domain controller, which does not know when it ended");
  } else if (e.kind === "out") t = `Signed out${o.host ? (e.src === "dev" ? " of " : " at ") + placeLink(e) : ""}`;
  else if (e.kind === "lock") t = (e.via === "rdp" ? "Left the Remote Desktop session open" : "Locked the screen") + at;
  else if (e.kind === "unlock") t = (e.via === "rdp" ? "Came back to the Remote Desktop session" : "Unlocked the screen") + at;
  else if (e.kind === "fail") { t = `Refused${e.times ? ` ${e.times} times` : ""}${at}${via}${from}`; sub.push(esc(e.detail) + (e.times ? `, from ${when(e.first)} to ${clockOf(e.ts)}` : "")); }
  else if (e.kind === "lockout") { t = `Locked out${o.host ? `, from ${placeLink(e)}` : ""}`; sub.push(esc(e.detail)); }
  else if (e.kind === "program") t = `Started <span class="mono">${esc(e.detail)}</span>${at}`;
  else if (e.kind === "config") t = `Changed the configuration${o.host ? ` of ${placeLink(e)}` : ""}${from}`;
  else if (e.kind === "cleared") t = `Cleared the Security log${o.host ? ` of ${placeLink(e)}` : ""}`;
  else t = esc(e.detail || e.kind);
  return { t: o.who && e.who ? `${personLink(e.who, e.name)}: ${t[0].toLowerCase()}${t.slice(1)}` : t, sub: sub.filter(Boolean).join(". ") };
}
const TONE = { fail: "bad", lockout: "bad", cleared: "bad", lock: "dim", unlock: "dim", program: "dim", out: "dim" };
/* the same refusal again and again is one line, with how often */
function folded(ev) {
  const out = [];
  for (const e of ev) {
    const p = out[out.length - 1];
    if (p && e.kind === "fail" && p.kind === "fail" && p.who === e.who && p.host === e.host && p.detail === e.detail && dayKey(p.ts) === dayKey(e.ts) && new Date(p.first || p.ts) - new Date(e.ts) < 36e5)
      out[out.length - 1] = { ...p, times: (p.times || 1) + 1, first: e.ts };
    else out.push(e);
  }
  return out;
}
/* events under the day they belong to */
function timeline(ev, o) {
  let day = "";
  return folded(ev).map((e) => {
    const k = dayKey(e.ts), s = sayEvent(e, o), head = k === day ? "" : `<h4>${esc(dayName(e.ts))}</h4>`;
    day = k;
    return `${head}<div class="pe ${TONE[e.kind] || ""}${e.open ? " on" : ""}"><time>${esc(clockOf(e.ts))}</time><div><span>${s.t}</span>${s.sub ? `<small>${s.sub}</small>` : ""}</div></div>`;
  }).join("");
}
const onText = (v, host) => `${host ? placeLink(v) + ", " : ""}since ${esc(when(v.since))}${v.locked ? ", screen locked" : ""}${v.via === "rdp" ? `, over Remote Desktop${v.frm ? " from " + esc(v.frm) : ""}` : ""}${v.off ? '. <span class="err">This computer does not answer now</span>' : ""}`;

/* where the data stands: nothing connected, or somebody stopped sending */
function sourceNote(st) {
  if (st.demo) return `<p class="pp-note">These people are invented, to try the page with. They go when the first domain controller connects. <a href="#/settings/ad">Connect Active Directory</a></p>`;
  const lost = st.sources.filter((s) => s.lost), err = st.sources.filter((s) => s.error && !s.lost);
  return lost.map((s) => `<p class="pp-note bad">Nothing from ${esc(s.computer)} since ${esc(when(s.seen))}. Sign-ins it checks are missing here until it is back, then they arrive.</p>`).join("")
    + err.map((s) => `<p class="pp-note bad">${esc(s.computer)}: ${esc(s.error)}</p>`).join("");
}
const attRow = (a) => `<div class="pe ${a.level > 1 ? "bad" : "warn"}"><time>${esc(when(a.ts))}</time><div><span>${a.who ? `<b>${personLink(a.who, a.name)}</b> ${esc(a.text)}` : `<b>${placeLink(a)}</b>: ${esc(a.text)}`}</span>${a.who && a.host ? `<small>${a.what === "cleared" ? "On" : "From"} ${placeLink(a)}</small>` : ""}</div></div>`;

/* ---------------------------------------------------------------- everyone, and the activity of all */
PAGES.people = async (args, soft) => {
  const v = $("#view");
  if (!isAdmin()) return void (v.innerHTML = "<p>Only an administrator can see who signs in where.</p>");
  const act = args[0] === "activity";
  if (soft && Date.now() - PP.at < 8000) return;
  PP.at = Date.now();
  if (act) return activityPage(soft);
  const d = (PP.data = await api("/api/people")), st = d.status;
  if (ROUTE !== "people" || ARGS[0] === "activity") return;
  if (!d.people.length && !st.token) {
    v.innerHTML = `<div class="card pp-empty"><h3>Who signs in where</h3><p>Connect the Active Directory, and every account of the domain gets a page here: which computers it signs in to, when, and which passwords were refused.</p>
      <p><a class="btn primary" href="#/settings/ad">Connect Active Directory</a></p></div>`;
    return;
  }
  const wait = !d.people.length ? '<p class="pp-note">The token is made. The list fills in when the script runs on the first domain controller. <a href="#/settings/ad">See the command</a></p>' : "";
  const where = (p) => (p.on.length ? `<span class="pill up">Signed in</span> ${placeLink(p.on[0])}${p.on.length > 1 ? ` and ${p.on.length - 1} more` : ""}` : p.last ? placeLink(p.last) : '<span class="muted">Never seen</span>');
  const state = (p) => (p.gone ? "Deleted" : p.unknown ? "Not in the directory" : p.local ? "Local account" : !p.enabled ? "Disabled" : p.locked ? "Locked out" : "");
  const o = {
    id: "people", title: "People", one: "account", lead: `Accounts of ${esc(st.directory.domain || "the domain")} and where they sign in. Only administrators see this, and opening somebody's page is written to the audit log.`,
    find: "Name, account, department or computer", rows: () => PP.data.people,
    top: `${tabs("#/people", "", [["", "Everyone"], ["activity", "Activity"]])}<div id="ppTop"></div>`,
    text: (p) => `${p.name} ${p.display} ${p.dept} ${p.title} ${p.last ? p.last.host : ""} ${p.on.map((x) => x.host).join(" ")}`,
    filters: [{ k: "show", t: "Everybody", o: () => [["on", "Signed in now"], ["seen", "Seen signing in"], ["never", "Never seen"], ["refused", "Refused in the last day"], ["admin", "Can change the domain"], ["off", "Disabled, locked or deleted"]],
      is: (p, x) => ({ on: p.on.length > 0, seen: !!p.last, never: !p.last, refused: p.fails > 0, admin: p.admin, off: p.gone || !p.enabled || p.locked })[x] },
      { k: "site", t: "Any site", o: () => [...NET.data.sites.values()].map((s) => [s.key, s.name]), is: (p, x) => (p.on.length ? p.on.some((y) => y.site === x) : p.last && p.last.site === x) }],
    cols: [
      { t: "Person", v: (p) => p.display || p.name, h: (p) => `<b><a href="${personHref(p.id)}">${esc(p.display || p.name)}</a></b>${p.display ? `<div class="muted quiet">${esc(p.name)}</div>` : ""}` },
      { t: "Department", v: (p) => p.dept, h: (p) => esc(p.dept) },
      { t: "Where", v: (p) => (p.on[0] || p.last || {}).host || "", h: where },
      { t: "Last sign-in", v: (p) => (p.last ? Date.parse(p.last.ts) : 0), h: (p) => (p.last ? `<span class="nw">${esc(when(p.last.ts))}</span>` : "") },
      { t: "Refused, 24 h", v: (p) => p.fails, h: (p) => (p.fails ? `<span class="err">${p.fails}</span>` : "") },
      { t: "Account", v: (p) => state(p) || (p.admin ? "Administrator" : ""), h: (p) => (state(p) ? `<span class="pill ${p.locked && !p.gone ? "bad" : "warn"}">${state(p)}</span>` : p.admin ? '<span class="pill">Administrator</span>' : "") },
    ],
  };
  list(o, soft);
  setHtml($("#ppTop"), sourceNote(st) + wait + (d.attention.length ? `<div class="card pp-att"><h3>Worth a look, last 24 hours</h3>${d.attention.slice(0, 6).map(attRow).join("")}</div>` : ""));
};

async function activityPage(soft) {
  if (!soft || !$("#ppAct")) {
    $("#view").innerHTML = `<div id="ppAct"><div class="page-h"><h2>People</h2><p class="lead">Every sign-in, refusal and change to an account, newest first.</p></div>${tabs("#/people", "activity", [["", "Everyone"], ["activity", "Activity"]])}
      <div class="bar"><input id="paQ" type="search" placeholder="Name, computer, address" aria-label="Search the activity" value="${esc(QUERY.get("q") || "")}">
      <select id="paK" aria-label="What happened">${[["", "Without screen locks"], ["in", "Sign-ins"], ["fail", "Refused and locked out"], ["account", "Changes to accounts"], ["config", "Changes to network devices"], ["lock", "Screen locks"], ["program", "Programs started"], ["all", "Everything"]].map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select>
      <select id="paD" aria-label="How far back">${[[1, "Last 24 hours"], [7, "Last 7 days"], [30, "Last 30 days"], [180, "Last 180 days"]].map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select><span id="paN" class="muted" role="status"></span></div>
      <div id="paTop"></div><div class="card" id="paL"></div></div>`;
    $("#paK").value = QUERY.get("kind") || ""; $("#paD").value = QUERY.get("days") || "1";
    const go = () => {
      for (const [k, x] of [["q", $("#paQ").value.trim()], ["kind", $("#paK").value], ["days", $("#paD").value === "1" ? "" : $("#paD").value]]) x ? QUERY.set(k, x) : QUERY.delete(k);
      keepQuery(); fill();
    };
    let t; $("#paQ").oninput = () => { clearTimeout(t); t = setTimeout(go, 250); };
    $("#paK").onchange = $("#paD").onchange = go;
  }
  const fill = async () => {
    const q = new URLSearchParams({ q: QUERY.get("q") || "", kind: QUERY.get("kind") || "", days: QUERY.get("days") || "1" });
    const [r, st] = await Promise.all([api(`/api/signins?${q}`), api("/api/ad/status")]);
    if (!$("#ppAct")) return;
    setHtml($("#paTop"), sourceNote(st));
    $("#paN").textContent = r.more ? `The newest ${r.events.length}` : plural(r.events.length, "entry", "entries");
    setHtml($("#paL"), timeline(r.events, { who: true, host: true }) || '<p class="nomatch">Nothing in this time.</p>');
  };
  await fill();
}

/* ---------------------------------------------------------------- one person */
PAGES.person = async (args, soft) => {
  const id = args.join("/"), v = $("#view");
  if (!isAdmin()) return void (v.innerHTML = "<p>Only an administrator can see who signs in where.</p>");
  if (soft && Date.now() - PP.at < 8000) return;
  PP.at = Date.now();
  let d;
  try { d = await api(`/api/people/${encodeURIComponent(id)}?days=${PP.days}${soft ? "" : "&opened=1"}`); }
  catch (e) { return void (soft || (v.innerHTML = `<p>${esc(e.message)}.</p><p><a href="#/people">All people</a></p>`)); }
  if (ROUTE !== "person" || ARGS.join("/") !== id) return;
  PP.one = d;
  if (!soft || !$("#ppPage") || $("#ppPage").dataset.id !== id) {
    v.innerHTML = `<div id="ppPage" data-id="${esc(id)}">${crumbs('<a href="#/people">People</a>', esc(d.display || d.name))}<div class="page-h"><h2>${esc(d.display || d.name)}</h2><span id="ppSt"></span><span class="muted">${esc([d.display ? d.name : "", d.title, d.dept].filter(Boolean).join(", "))}</span></div>
      <div id="ppNote"></div><div class="pp-grid"><div class="card"><div class="ov-h"><h3>What happened</h3><span class="bar pp-bar"><select id="ppShow" aria-label="What to show"></select><select id="ppDays" aria-label="How far back">${[[1, "24 hours"], [7, "7 days"], [14, "14 days"], [30, "30 days"], [90, "90 days"], [180, "180 days"]].map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></span></div><div id="ppL"></div></div>
      <div><div class="card"><h3>Now</h3><div id="ppNow"></div></div><div class="card"><h3>Computers used</h3><div id="ppUsed"></div></div><div class="card"><h3>Account</h3><div class="kv" id="ppKv"></div></div></div></div></div>`;
    $("#ppDays").value = String(PP.days);
    $("#ppDays").onchange = (e) => { PP.days = +e.target.value; PP.at = 0; PAGES.person(ARGS, true); };
    $("#ppShow").innerHTML = `<option value="main">Without screen locks</option><option value="all">Everything</option><option value="in">Sign-ins</option><option value="fail">Refused</option>${d.programs ? '<option value="program">Programs</option>' : ""}`;
    $("#ppShow").value = PP.show;
    if (!$("#ppShow").value) $("#ppShow").value = PP.show = "main";
    $("#ppShow").onchange = (e) => { PP.show = e.target.value; fillPerson(); };
  }
  fillPerson();
};
function fillPerson() {
  const d = PP.one, st = d.status, fromPc = d.used.some((u) => u.src === "pc") || d.on.length;
  const pick = { main: (e) => !["lock", "unlock", "program"].includes(e.kind), all: () => true, in: (e) => ["in", "out"].includes(e.kind), fail: (e) => ["fail", "lockout"].includes(e.kind), program: (e) => e.kind === "program" }[PP.show];
  const ev = d.events.filter(pick), last = d.events.find((e) => e.kind === "in");
  setHtml($("#ppNote"), sourceNote(st));
  setHtml($("#ppSt"), (d.gone ? '<span class="pill warn">Deleted from the directory</span>' : d.unknown ? '<span class="pill warn">Not in the directory</span>' : d.local ? '<span class="pill warn">Local account</span>' : !d.enabled ? '<span class="pill warn">Disabled</span>' : d.locked ? '<span class="pill bad">Locked out</span>' : "") + (d.admin ? ' <span class="pill">Administrator</span>' : ""));
  setHtml($("#ppNow"), d.on.length ? d.on.map((x) => `<p class="pp-on"><span class="pill up">Signed in</span> ${onText(x, true)}</p>`).join("")
    : last ? `<p>${fromPc ? "Not signed in anywhere that reports it." : "Whether the session is still open is not known: the domain controller only sees the sign-in."}</p><p class="muted">Last seen at ${placeLink(last)}, ${esc(when(last.ts))}.</p>` : '<p class="muted">No sign-in in this time.</p>');
  const top = Math.max(1, ...d.used.map((u) => u.n));
  setHtml($("#ppUsed"), d.used.length ? d.used.slice(0, 12).map((u) => `<div class="pp-use"><span>${placeLink(u)}</span><i style="--w:${Math.round((u.n / top) * 100)}%"></i><b>${u.n}</b><small>${esc(u.site ? siteName(u.site) + ", " : "")}last ${esc(when(u.last))}</small></div>`).join("") : '<p class="muted">None in this time.</p>');
  setHtml($("#ppKv"), [["Account", `<span class="mono">${esc(d.name)}</span>`], ["Department", esc(d.dept)], ["Title", esc(d.title)], ["Groups", d.groups.length ? d.groups.map((g) => `<span class="pill">${esc(g)}</span>`).join(" ") : ""], ["Domain", d.local ? "None. The account exists on that computer only" : esc(st.directory.domain)]].filter((x) => x[1]).map(([k, x]) => `<div>${k}</div><div>${x}</div>`).join(""));
  setHtml($("#ppL"), (timeline(ev, { host: true }) || `<p class="nomatch">Nothing in the last ${d.days} day${d.days > 1 ? "s" : ""}.</p>`) + (d.cut ? '<p class="muted">Only the newest entries are shown. Choose a shorter time to see all of it.</p>' : ""));
}

/* ---------------------------------------------------------------- who used this computer or device */
async function usedBy(key, into, dev) {
  if (!isAdmin()) return;
  const d = await api(`/api/signins?host=${encodeURIComponent(key)}`).catch(() => null);
  if (!d || !document.contains(into) || (!d.status.token && !d.status.demo && !d.events.length)) return;
  const now = d.on.map((v) => `<p class="pp-on"><span class="pill up">Signed in</span> ${personLink(v.who, v.name)}, ${onText(v)}</p>`).join("");
  into.innerHTML = `<div class="card"><h3>Who signed in here</h3>${d.status.demo ? '<p class="muted">Invented people, until a domain controller is connected.</p>' : ""}${now}${timeline(d.events.slice(0, 25), { who: true }) || `<p class="muted" style="margin:0">Nobody in the last 30 days${dev ? ". A device says who signs in to it when it sends its logs here" : ""}.</p>`}
    ${d.events.length > 25 || d.more ? `<p style="margin:10px 0 0"><a href="#/people/activity?q=${encodeURIComponent(key.split("|")[0])}&days=30">All of it</a></p>` : ""}</div>`;
}
const _hostP = PAGES.host;
PAGES.host = (args, soft, moved) => {
  _hostP(args, soft, moved);
  const h = NET.data.byKey.get(args.join("/")), p = $("#hostPage");
  if (!h || !p || p.dataset.used === h.key) return;
  p.dataset.used = h.key;
  p.insertAdjacentHTML("beforeend", '<div id="hUsed"></div>');
  usedBy(h.key, $("#hUsed"));
};
const _devEv = deviceEvents;
deviceEvents = async function (d, body, probs) {
  await _devEv(d, body, probs);
  if (!isAdmin() || !document.contains(body)) return;
  let x = $("#dUsed", body);
  if (!x) { body.insertAdjacentHTML("beforeend", '<div id="dUsed"></div>'); x = $("#dUsed", body); }
  usedBy(d.name, x, true);
};

/* ---------------------------------------------------------------- settings */
const _settingsP = renderSettings;
renderSettings = async function () {
  await _settingsP();
  if (!isAdmin() || !$(".grid2")) return;
  const st = await api("/api/ad/status");
  $(".grid2").insertAdjacentHTML("afterbegin", `<div class="card pp-set" data-tab="ad"><h3>Active Directory</h3>
    <p class="muted" style="margin-top:0">A script on the domain controller sends NetTwin the list of accounts and who signs in from which computer. It only sends: NetTwin gets no password of the domain and opens no connection to the controller.</p>
    <div id="adSrc"></div>
    <h4>Connect a domain controller</h4>
    <ol class="pp-steps"><li>Choose the address of NetTwin that the domain controller can reach.<div class="form-row"><label style="flex:1">Address<input id="adUrl" value="${esc(location.origin)}" inputmode="url"></label></div></li>
      <li><button type="button" class="btn primary" id="adTok">${st.token ? "Make a new token" : "Make the command"}</button>${st.token ? ' <span class="muted">The one in use stops working, so the command has to run again on every controller.</span>' : ""}<p class="err" id="adErr" hidden></p></li>
      <li id="adStep" hidden>Open PowerShell as administrator on <b>every</b> domain controller, because each one knows only the sign-ins it checked itself. Paste this:<div class="pp-cmd"><pre id="adCmd"></pre><button type="button" class="btn small" id="adCopy">Copy</button></div><p class="muted">The token is in the command and is not shown again. The firewall has to let the controllers reach NetTwin on this port.</p></li></ol>
    <details><summary>Sign-out, screen locks and programs, from the workstations</summary><p>A domain controller sees a sign-in, but never the end of it. For that, the same script runs on the workstation. Try it on one first.</p><div id="adPc"><p class="muted">Make the command above, and the one for workstations appears here too.</p></div></details>
    <form id="adKeep"><div class="form-row" style="margin-top:14px"><label>Keep sign-ins for<span><input name="d" type="number" min="1" max="3650" value="${esc(st.keep_days)}" style="width:90px"> days</span></label></div><button class="btn">Save</button></form></div>`);
  settingsTab();
  const src = (s) => setHtml($("#adSrc"), s.demo ? '<p class="pp-note">Demo data is on. It goes when the first domain controller connects.</p>'
    : s.sources.length ? `<table><tr><th>Sends to NetTwin</th><th>As</th><th>Last contact</th><th>Events</th><th></th></tr>${s.sources.map((x) => `<tr><td><span class="st"><i class="dot ${x.lost || x.error ? "down" : "up"}"></i>${esc(x.computer)}</span>${x.error ? `<div class="err">${esc(x.error)}</div>` : ""}</td><td>${x.role === "dc" ? "Domain controller" : "Workstation"}</td><td>${esc(when(x.seen))}</td><td>${x.events}</td><td>${x.lost ? `<button type="button" class="btn small" data-forget="${esc(x.computer)}">Remove</button>` : ""}</td></tr>`).join("")}</table>
      <p class="muted">${s.directory.at ? `${plural(s.directory.users, "account")} of ${esc(s.directory.domain)}, read at ${esc(when(s.directory.at))}.` : "No list of accounts yet."}</p>` : s.token ? '<p class="pp-note">Nothing has arrived yet.</p>' : "");
  src(st);
  const timer = setInterval(async () => { if (!$("#adSrc")) return clearInterval(timer); src(await api("/api/ad/status").catch(() => st)); }, 5000);
  $("#adSrc").onclick = async (e) => {
    const b = e.target.closest("[data-forget]");
    if (b) { await api(`/api/ad/sources/${encodeURIComponent(b.dataset.forget)}`, { method: "DELETE" }).catch(() => {}); src(await api("/api/ad/status")); }
  };
  const cmd = (url, tok, more) => `$u = '${url}'; $f = "$env:TEMP\\Install-NetTwinForwarder.ps1"\nInvoke-WebRequest "$u/tools/windows/Install-NetTwinForwarder.ps1" -OutFile $f -UseBasicParsing\npowershell -ExecutionPolicy Bypass -File $f -Url $u -Token ${tok}${more}`;
  $("#adTok").onclick = async () => {
    const url = $("#adUrl").value.trim().replace(/\/+$/, ""), bad = !/^https?:\/\/[\w.\-[\]:]+$/.test(url) ? "The address has to look like http://10.1.20.93:8080" : /^https?:\/\/(localhost|127\.|\[::1\])/.test(url) ? "On the domain controller, localhost is the controller itself. Give the address of this server." : "";
    $("#adErr").hidden = !bad; $("#adErr").textContent = bad;
    if (bad) return;
    if (st.token && !confirm("The token in use stops working. The command has to run again on every domain controller and workstation. Go on?")) return;
    const { token } = await api("/api/ad/token", { method: "POST" });
    $("#adStep").hidden = false;
    $("#adCmd").textContent = cmd(url, token, "");
    $("#adPc").innerHTML = `<div class="pp-cmd"><pre></pre><button type="button" class="btn small">Copy</button></div><p class="muted">Add <code class="mono">-Programs</code> at the end to record which programs are started. That is a lot of data about people: tell them first.</p>`;
    $("#adPc pre").textContent = cmd(url, token, " -Role Workstation");
    $("#adPc button").onclick = () => SHELL.copy($("#adPc pre").textContent).then((ok) => toast(ok ? "Copied" : "Mark the text instead."));
    $("#adTok").disabled = true;
  };
  $("#adCopy").onclick = () => SHELL.copy($("#adCmd").textContent).then((ok) => toast(ok ? "Copied" : "The browser did not allow copying. Mark the text instead."));
  $("#adKeep").onsubmit = async (e) => { e.preventDefault(); try { await api("/api/settings", { method: "PUT", body: { ad: { keep_days: +e.target.d.value } } }); toast("Saved"); } catch (err) { toast(err.message, 5000); } };
};

/* the pages refresh by themselves; and the search knows the people */
setInterval(() => { if ((ROUTE === "people" || ROUTE === "person") && !document.hidden && !$("#modal:not(.hidden)")) PAGES[ROUTE](ARGS, true); }, 10000);
