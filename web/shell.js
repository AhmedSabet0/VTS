/* The frame every NetTwin page shares: navigation on the left, live status and the user on top.
   web/app.js and web3d/assets/js/features/live.js feed it; it holds no data of its own. */
"use strict";

const SHELL = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const I = {
    overview: '<path d="M3 11.5 12 4l9 7.5M5.5 9.8V20h13V9.8M10 20v-6h4v6"/>',
    map: '<path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5V4l-6 2.5zM9 4v13M15 6.5v13"/>',
    topology: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="2.5" y="16" width="6" height="5" rx="1"/><rect x="15.5" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M5.5 16v-4h13v4"/>',
    simulator: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="m3.5 7.5 8.5 6 8.5-6"/>',
    problems: '<path d="M12 4 2.8 19.5h18.4zM12 10v4.5M12 17.2v.1"/>',
    zabbix: '<path d="M3 12.5h4l2.5-7 4.5 13 2.5-6H21"/>',
    incidents: '<path d="M6 10a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 16 6 10zM10 20.5h4"/>',
    devices: '<rect x="3" y="4.5" width="18" height="6" rx="1.2"/><rect x="3" y="13.5" width="18" height="6" rx="1.2"/><path d="M6.5 7.5h.01M6.5 16.5h.01M10 7.5h7.5M10 16.5h7.5"/>',
    hosts: '<rect x="3" y="4.5" width="18" height="11.5" rx="1.5"/><path d="M8.5 20h7M12 16v4"/>',
    analysis: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M7.5 11.5l2-2.5 2 2.5 2-3"/>',
    people: '<circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.5c.4-3.6 2.8-5.6 6.2-5.6s5.8 2 6.2 5.6M15.6 4.9a3.4 3.4 0 0 1 0 6.2M17.4 14.3c2.2.7 3.5 2.5 3.8 5.2"/>',
    logs: '<path d="M5 3.5h14v17H5zM8.5 8h7M8.5 12h7M8.5 16h4"/>',
    sites: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
    cables: '<path d="M5 3.5v5M9 3.5v5M3.5 8.5h7v2.5a3.5 3.5 0 0 1-7 0zM7 14.5V17a3.5 3.5 0 0 0 7 0V8a3.2 3.2 0 0 1 6.4 0v12.5"/>',
    vlans: '<rect x="3" y="3.5" width="18" height="5" rx="1.2"/><rect x="3" y="15.5" width="18" height="5" rx="1.2"/><path d="M7 8.5v7M12 8.5v7M17 8.5v7"/>',
    help: '<circle cx="12" cy="12" r="8.7"/><path d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2.9-1.2 1.8M12 16.6v.1"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  };
  const ITEMS = [
    ["overview", "Overview", "/#/overview"],
    ["map", "Map", "/3d/"],
    ["topology", "Topology", "/3d/?view=network"],
    ["simulator", "Simulator", "/3d/?view=sim"],
    null,
    ["problems", "Problems", "/#/problems"],
    ["logs", "Logs", "/#/logs"],
    ["people", "People", "/#/people"],
    null,
    ["sites", "Sites", "/#/sites"],
    ["devices", "Devices", "/#/devices"],
    ["hosts", "Hosts", "/#/hosts"],
    ["cables", "Cables", "/#/cables"],
    ["vlans", "VLANs", "/#/vlans"],
    ["help", "Help", "/#/help"],
    ["settings", "Settings", "/#/settings"],
  ];
  const ADMIN = new Set(["people", "settings"]); // only an administrator has these
  let H = {};
  const el = (id) => document.getElementById(id);

  /* o: { onUser: {password, signout}, take: {page: fn} } - `take` lets the 3D page switch its own
     views without a reload */
  function mount(o) {
    H = o || {};
    document.body.insertAdjacentHTML(
      "afterbegin",
      `<aside id="shell"><a class="logo" href="/3d/"><img src="/static/get-group-logo.svg" alt="GET Group">NetTwin</a>
        <nav aria-label="Main">${ITEMS.map((x) =>
          x ? `<a href="${x[2]}" data-page="${x[0]}"${x[0] === "help" ? ' class="end"' : ADMIN.has(x[0]) ? " hidden" : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${I[x[0]]}</svg>${x[1]}<b id="nb-${x[0]}"></b></a>` : "<hr>").join("")}</nav></aside>
      <header id="topbar"><div id="tbMid"></div><div id="tbEnd"><div class="tb-stat" id="tbStat"></div><a class="tb-demo" id="tbDemo" href="/#/help" title="These numbers are made up, for trying NetTwin. For the real network set DEMO_MODE=0 on the server." hidden>Demo data</a><span class="tb-live" id="tbLive" title="">Live</span>
        <div class="tb-user"><button type="button" id="tbUser" aria-haspopup="true" aria-expanded="false" aria-label="Account">?</button>
          <div class="tb-menu" id="tbMenu" hidden><p id="tbWho"></p><button type="button" id="tbPw">Change password</button><button type="button" id="tbOut">Sign out</button></div></div></div></header>`,
    );
    el("shell").addEventListener("click", (ev) => {
      const a = ev.target.closest("[data-page]");
      if (!a || ev.ctrlKey || ev.metaKey || ev.shiftKey || !H.take || !H.take[a.dataset.page]) return;
      ev.preventDefault();
      H.take[a.dataset.page]();
      active(a.dataset.page);
    });
    const menu = el("tbMenu"),
      btn = el("tbUser");
    const open = (on) => {
      menu.hidden = !on;
      btn.setAttribute("aria-expanded", on);
    };
    btn.addEventListener("click", () => open(menu.hidden));
    document.addEventListener("pointerdown", (ev) => !ev.target.closest(".tb-user") && open(false));
    document.addEventListener("keydown", (ev) => ev.key === "Escape" && open(false));
    el("tbPw").addEventListener("click", () => (open(false), H.password && H.password()));
    el("tbOut").addEventListener("click", () => H.signout && H.signout());
  }
  function active(page) {
    document.querySelectorAll("#shell [data-page]").forEach((a) => {
      if (a.dataset.page !== page) return a.removeAttribute("aria-current");
      if (a.getAttribute("aria-current")) return;
      a.setAttribute("aria-current", "page");
      if (innerWidth <= 860) a.scrollIntoView({ block: "nearest", inline: "center" }); // the bar at the foot of a phone scrolls
    });
  }
  function user(me) {
    el("tbUser").textContent = (me.username || "?").slice(0, 2);
    el("tbWho").innerHTML = `<b>${esc(me.username)}</b>${me.role === "admin" ? "Administrator" : "Viewer"}`;
    el("tbDemo").hidden = !me.demo;
    for (const p of ADMIN) document.querySelector(`#shell [data-page="${p}"]`).hidden = me.role !== "admin";
  }
  // the counts come out of the same /api/state payload on every page
  function state(s) {
    const c = { up: 0, down: 0, unreachable: 0 };
    for (const d of Object.values(s.devices)) if (d.status in c) c[d.status]++;
    const hosts = Object.values(s.hosts).filter((h) => h.status === "down").length;
    const chip = (n, label, col, href, bad, say) =>
      `<a href="${href}" class="${n ? (bad ? "hot" : "") : "zero"}" style="--c:${col}" title="${n} ${say}. Click for the list."><b>${n}</b><span>${label}</span></a>`;
    el("tbStat").innerHTML =
      chip(c.up, "up", "var(--nt-ok)", "/#/devices?status=up", 0, "devices answer") +
      chip(c.down, "down", "var(--nt-bad)", "/#/devices?status=down", true, "devices are down") +
      chip(c.unreachable, "cut off", "var(--nt-cut)", "/#/devices?status=unreachable", 0, "devices are cut off by another failure") +
      chip(hosts, "hosts down", "var(--nt-warn)", "/#/hosts?status=down", 0, "hosts do not answer");
    const active_ = s.problems.filter((p) => !p.suppressed_by);
    const badge = (id, n, cls) => {
      const b = el("nb-" + id);
      b.textContent = n || "";
      b.className = cls;
    };
    // what NetTwin finds itself and what Zabbix reports, in one number
    const z = s.zabbix && s.zabbix.on ? s.zabbix.problems : [];
    badge("problems", active_.length + z.length, active_.some((p) => ["High", "Disaster"].includes(p.severity)) || z.some((p) => p.level >= 3) ? "alarm" : "note");
    if (typeof NET !== "undefined") NET.setLive(s);
  }
  // how the numbers arrive: server push, polling, or not at all
  function source(kind) {
    const b = el("tbLive");
    if (!b) return;
    b.textContent = { push: "Live", poll: "Every 4 s", off: "No contact" }[kind];
    b.className = "tb-live" + (kind === "push" ? "" : kind === "poll" ? " poll" : " off");
    b.title = {
      push: "The server sends every change the moment it sees it",
      poll: "Server push is down, so the page asks every 4 seconds",
      off: "The monitor server is not answering. Trying again.",
    }[kind];
  }
  const wire = (o) => (H = o);
  /* copy to the clipboard, also on a plain http:// address, where the browser has no clipboard API */
  async function copy(text) {
    try {
      if (navigator.clipboard && isSecureContext) return await navigator.clipboard.writeText(text), true;
    } catch (e) {
      /* fall through to the older way */
    }
    const t = document.createElement("textarea");
    t.value = text;
    t.style.cssText = "position:fixed;left:-99px;top:0;opacity:0";
    document.body.append(t);
    t.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      /* not allowed either */
    }
    t.remove();
    return ok;
  }
  return { mount, copy, wire, active, user, state, source, slot: () => el("tbMid") };
})();
