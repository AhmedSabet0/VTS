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
    logs: '<path d="M5 3.5h14v17H5zM8.5 8h7M8.5 12h7M8.5 16h4"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  };
  const ITEMS = [
    ["overview", "Overview", "/#/overview"],
    ["map", "Map", "/3d/"],
    ["topology", "Topology", "/3d/?view=network"],
    ["simulator", "Simulator", "/3d/?view=sim"],
    null,
    ["problems", "Problems", "/#/problems"],
    ["zabbix", "Zabbix", "/#/zabbix"],
    ["incidents", "Incidents", "/#/incidents"],
    ["analysis", "Analysis", "/#/analysis"],
    ["logs", "Logs", "/#/logs"],
    null,
    ["devices", "Devices", "/#/devices"],
    ["hosts", "Hosts", "/#/hosts"],
    ["settings", "Settings", "/#/settings"],
  ];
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
          x ? `<a href="${x[2]}" data-page="${x[0]}"${x[0] === "settings" ? ' class="end" hidden' : x[0] === "zabbix" ? " hidden" : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${I[x[0]]}</svg>${x[1]}<b id="nb-${x[0]}"></b></a>` : "<hr>").join("")}</nav></aside>
      <header id="topbar"><div id="tbMid"></div><div id="tbEnd"><div class="tb-stat" id="tbStat"></div><span class="tb-demo" id="tbDemo" hidden>Demo data</span><span class="tb-live" id="tbLive" title="">Live</span>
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
      if (a.dataset.page === page) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }
  function user(me) {
    el("tbUser").textContent = (me.username || "?").slice(0, 2);
    el("tbWho").innerHTML = `<b>${esc(me.username)}</b>${me.role === "admin" ? "Administrator" : "Viewer"}`;
    el("tbDemo").hidden = !me.demo;
    document.querySelector('#shell [data-page="settings"]').hidden = me.role !== "admin";
  }
  // the counts come out of the same /api/state payload on every page
  function state(s) {
    const c = { up: 0, down: 0, unreachable: 0 };
    for (const d of Object.values(s.devices)) if (d.status in c) c[d.status]++;
    const hosts = Object.values(s.hosts).filter((h) => h.status === "down").length;
    const chip = (n, label, col, href, bad) =>
      `<a href="${href}" class="${n ? (bad ? "hot" : "") : "zero"}" style="--c:${col}" title="${n} ${label}"><b>${n}</b><span>${label}</span></a>`;
    el("tbStat").innerHTML =
      chip(c.up, "up", "var(--nt-ok)", "/#/devices") +
      chip(c.down, "down", "var(--nt-bad)", "/#/devices", true) +
      chip(c.unreachable, "cut off", "var(--nt-cut)", "/#/devices") +
      chip(hosts, "hosts down", "var(--nt-warn)", "/#/hosts");
    const active_ = s.problems.filter((p) => !p.suppressed_by);
    const badge = (id, n, cls) => {
      const b = el("nb-" + id);
      b.textContent = n || "";
      b.className = cls;
    };
    badge("problems", active_.length, active_.some((p) => ["High", "Disaster"].includes(p.severity)) ? "alarm" : "note");
    badge("incidents", s.incidents.length, "alarm");
    badge("analysis", (s.findings || []).length, "note");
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
  return { mount, wire, active, user, state, source, slot: () => el("tbMid") };
})();
