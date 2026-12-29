/* Side panel for devices, hosts and sites */
"use strict";

/* ---------------------------------------------------------------- inspector */
const panel = $("#panel"),
  phead = $("#phead"),
  pbody = $("#pbody");
let current = null,
  portFilter = "live",
  filterWas = null; // the filter to go back to, when picking a port had to change it
const stColor = (st) =>
  st === "Active" ? "var(--ok)" : st === "Backup" ? "var(--bk)" : "var(--sp)";
const objOf = (name) => devs[name] || null;
function portRow(d, p, i) {
  const peer = p._peer || p._ep;
  const ip = p._ep ? p._ep.ip : p._peer && p._peer.ip;
  const note =
    p.note && !(p._ep && String(p.note).trim() === p._ep.ip)
      ? `<div class="note">${esc(p.note)}</div>`
      : "";
  return `<div class="row" id="r${i}" data-st="${esc(p.st)}" style="--rc:${stColor(p.st)}">
    <span class="pt">${esc(p.p)}</span>
    <div class="top">${p.dst && p.dst !== "—" ? (peer ? `<button class="dst" type="button" data-go="${i}">${esc(p.dst)}</button>` : `<span class="dst">${esc(p.dst)}</span>`) : `<span class="dst" style="color:var(--muted)">${esc(p.st === "Spare" ? "Spare" : p.role || "")}</span>`}
      ${p.dp && p.dp !== "—" ? `<span class="dp">⇢ ${esc(p.dp)}</span>` : ""}</div>
    <div class="meta">${p.role && p.dst ? `<span>${esc(p.role)}</span>` : ""}
      ${p.vlan != null ? `<span class="tag v">VLAN ${esc(p.vlan)}</span>` : ""}${ip ? `<span class="tag ip">${esc(ip)}</span>` : ""}
      ${p.t === "sfp" ? `<span class="tag">SFP slot</span>` : p.t === "sfp+" ? `<span class="tag">10G SFP+ (FortiLink)</span>` : p.t === "shared" ? `<span class="tag">RJ-45 / SFP shared</span>` : ""}${p.notOnModel ? `<span class="tag e">not on this model</span>` : ""}${p._shut ? `<span class="tag e">admin down</span>` : ""}${p._vb != null ? `<span class="tag e">set to VLAN ${esc(p._vb)}</span>` : ""}${p.link ? `<span class="tag">${esc(p.link)}</span>` : ""}${p.label ? `<span class="tag">${esc(p.label)}</span>` : ""}
      ${p.knc ? `<span class="tag k">KNC ${esc(p.knc)}</span>` : ""}${p.loc ? `<span class="tag">${esc(p.loc)}</span>` : ""}
      ${p.st === "Backup" ? `<span class="tag" style="border-color:var(--bk);color:var(--bk)">Backup</span>` : ""}</div>${note}</div>`;
}
function head(kind, title, ip, color, whereHtml) {
  panel.style.setProperty("--pc", css(color));
  phead.innerHTML = `<button id="px" type="button" aria-label="Close inspector">×</button><div class="kind">${esc(kind)}</div><h3>${esc(title)}</h3>
    ${ip ? `<div class="ipline"><span class="ip">${esc(ip)}</span><button class="copy" type="button" data-copy="${esc(ip)}">Copy</button></div>` : ""}
    ${whereHtml ? `<div class="where">${whereHtml}</div>` : ""}`;
}
/* the page that has everything about a thing: graphs, events, its lists and its settings */
const pageLink = (href) => ` · <a href="${esc(href)}">Open its page</a>`;
function deviceWhere(d) {
  const site = `Site: <button type="button" data-site="${esc(d.site.key)}">${esc(d.site.title)}</button>`;
  if (d.ghost) return site + " · no port mapping file yet, showing what other devices say about it";
  if (!d.hidden && d.kind !== "ext")
    return site + ` · <button type="button" data-fail="${esc(d.name)}">Test its failure</button>` + pageLink(NET.url.dev(d.name));
  return site;
}
/* the front of the device, port for port: the copper sockets, then the fibre cages, first number on
   top the way they are printed on the metal; a management port stands apart */
function facePanel(d) {
  const rj = [],
    sf = [],
    aux = [];
  d.ports.forEach((p, i) => {
    if (p.notOnModel || p.t === "mgmt") aux.push([p, i]);
    else if (/sfp|shared/.test(p.t || "")) sf.push([p, i]);
    else rj.push([p, i]);
  });
  const label = (p) =>
    /^(MGMT|DMZ|WAN\d|HA\d|X\d)$/.test(String(p.p))
      ? String(p.p)
      : String(p.p).split("/").pop().replace(/[^\d]/g, "") || "·";
  const sock = ([p, i]) =>
    `<button type="button" data-port="${i}" class="${p.st === "Active" ? "a" : p.st === "Backup" ? "b" : ""}${/sfp|shared/.test(p.t || "") ? " sfp" : ""}${p.notOnModel ? " x" : ""}${p._shut ? " dn" : ""}" title="${esc(p.p)}${p.t === "sfp" ? " (SFP)" : ""} ${esc(p.dst || p.note || p.st)}">${esc(label(p))}</button>`;
  const banks = [];
  for (const [list, size] of [[rj, 12], [sf, 12], [aux, 12]])
    for (let i = 0; i < list.length; i += size) {
      const part = list.slice(i, i + size);
      banks.push(`<div class="bank${part.length < 5 && list !== sf ? " one" : ""}">${part.map(sock).join("")}</div>`);
    }
  return `<div class="face k-${d.kind}"><i class="lamps"></i>${banks.join("")}</div>`;
}
function renderDevice(d) {
  const n = (st) => d.ports.filter((p) => p.st === st).length;
  head(KIND[d.kind].label, d.name, d.ip || "", KIND[d.kind].color, deviceWhere(d));
  if (SIMX && SIMX.canCli(d))
    phead.insertAdjacentHTML(
      "beforeend",
      `<div class="cliline"><button type="button" class="clibtn" data-cli="${esc(d.name)}">Open console</button><span>Simulated CLI. Changes show on the map.</span></div>`
    );
  const logic = logicalHtml(d) + (SIMX ? SIMX.infoHtml(d) : "");
  if (!d.ports.length) {
    pbody.innerHTML = logic;
    return;
  }
  const H = d.hw,
    hwHtml = !H
      ? ""
      : `<div class="sec"><h4>Hardware</h4><dl class="kv">${H.model ? `<dt>Model</dt><dd>${esc(H.model)}</dd><dt>Ports</dt><dd>${H.total} · ${esc(H.summary)}</dd><dt>In port mapping</dt><dd>${d.ports.filter((p) => !p.hwOnly).length} of ${d.ports.length}</dd><dt>Source</dt><dd>${esc(H.src)}</dd>` : `<dt>Model</dt><dd>${esc(H.note)}</dd><dt>Ports</dt><dd>${d.ports.length} documented in the port mapping</dd>`}</dl>${
          H.extra
            ? `<div class="warn med" style="margin-top:8px"><b>${H.extra} ports are not on this model</b>The port mapping uses ${esc(
                d.ports
                  .filter((p) => p.notOnModel)
                  .map((p) => p.p)
                  .slice(0, 3)
                  .join(", ")
              )}${H.extra > 3 ? " …" : ""}, which a ${esc(H.model.split(" ")[0])} with its module does not have. Check the model or the port mapping.</div>`
            : ""
        }</div>`;
  pbody.innerHTML = `${logic}${hwHtml}<div class="stats"><div class="stat" style="--c:var(--ok)"><b>${n("Active")}</b><span>Active</span></div><div class="stat" style="--c:var(--bk)"><b>${n("Backup")}</b><span>Backup</span></div><div class="stat" style="--c:#7f9bbd"><b>${n("Spare")}</b><span>Spare</span></div></div>
   <div class="sec"><h4>Front panel</h4>${facePanel(d)}</div>
   ${backupHtml(d)}
   <div class="sec"><h4>Ports</h4><div class="filters">${[
     ["live", "Connected"],
     ["Backup", "Backup"],
     ["Spare", "Spare"],
     ["all", "All"],
   ]
     .map(
       ([k, l]) =>
         `<button type="button" class="chip" data-f="${k}" aria-pressed="${portFilter === k}">${l}</button>`
     )
     .join("")}</div>
   <div class="rows">${d.ports.map((p, i) => portRow(d, p, i)).join("")}</div></div>`;
  applyFilter();
  if (pickedPort && pickedPort.d === d) markPort();
}
/* the ports that are configured to take over from another one. Nothing is plugged into them and nothing
   is drawn for them: this list is where they are told */
function backupHtml(d) {
  const list = d.ports.map((p, i) => [p, i]).filter(([p]) => p.st === "Backup");
  if (!list.length) return "";
  const goes = (p) => {
    const t = p.dst && p.dst !== "—" ? (p._peer ? shortName(p._peer) : p.dst) : p.role || "";
    return esc(t) + (p.dp && p.dp !== "—" ? " " + esc(String(p.dp).replace(" (SFP)", "")) : "");
  };
  return `<div class="sec bkp"><h4>Backup ports (${list.length})</h4><p class="lead">Configured, with no cable in them.</p>
    <table class="tbl"><thead><tr><th>Port</th><th>Configured for</th><th>Backup of</th></tr></thead><tbody>${list
      .map(([p, i]) => {
        const now = primaryOf(d, p);
        return `<tr><td><button type="button" data-port="${i}">${esc(p.p)}</button></td><td>${goes(p)}${p.vlan != null ? `<small>${/^\d/.test(p.vlan) ? "VLAN " : ""}${esc(p.vlan)}</small>` : ""}</td><td>${
          now ? (now.d === d ? `${esc(String(now.p.p))}<small>of this device</small>` : `${esc(shortName(now.d))} ${esc(String(now.p.p))}`) : `<small>${esc(p.note || "")}</small>`
        }</td></tr>`;
      })
      .join("")}</tbody></table></div>`;
}
function applyFilter() {
  pbody.querySelectorAll(".row[data-st]").forEach((r) => {
    const st = r.dataset.st;
    r.style.display =
      portFilter === "all" || (portFilter === "live" ? st === "Active" : st === portFilter)
        ? ""
        : "none";
  });
  pbody
    .querySelectorAll("[data-f]")
    .forEach((b) => b.setAttribute("aria-pressed", b.dataset.f === portFilter));
}
function renderEndpoint(e) {
  const r = e.rec || {};
  head(
    e.role ? e.role + " host" : "Host",
    e.name,
    e.ip,
    e.color,
    `Site: <button type="button" data-site="${esc(e.site.key)}">${esc(e.site.title)}</button>${e.room ? " · " + esc(e.room) : ""}${pageLink(NET.url.host(e.name + "|" + (e.ip || "")))}`
  );
  const kv = [
    ["VLAN", e.vlan],
    ["Mask", r.mask],
    ["Gateway", r.gw],
    ["Runs", r.comp],
    ["OS", r.desc],
    ["Type", r.type],
    ["Location", r.loc],
  ].filter((x) => x[1] != null && x[1] !== "");
  pbody.innerHTML = `<div class="sec"><h4>Addressing</h4><dl class="kv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("") || "<dd>Not in the IP list by name. The address comes from the port mapping.</dd>"}</dl></div>
   <div class="sec"><h4>Plugged into</h4><div class="rows">${e.conns
     .map(
       (
         c,
         i
       ) => `<div class="row" data-conn="${i}" style="--rc:${c.port._cable ? css(CABLING.colour(c.port._cable)) : stColor(c.port.st)}"><span class="pt">${esc(c.port.p)}</span><div class="top"><button class="dst" type="button" data-dev="${esc(c.dev.name)}">${esc(c.dev.name)}</button>${c.port.dp && c.port.dp !== "—" ? `<span class="dp">host port ${esc(c.port.dp)}</span>` : ""}</div>
     <div class="meta">${c.port.vlan != null ? `<span class="tag v">VLAN ${esc(c.port.vlan)}</span>` : ""}${c.port.link ? `<span class="tag">${esc(c.port.link)}</span>` : ""}${c.port.label ? `<span class="tag">${esc(c.port.label)}</span>` : ""}${c.port.knc ? `<span class="tag k">KNC ${esc(c.port.knc)}</span>` : ""}${c.port.st === "Backup" ? `<span class="tag" style="border-color:var(--bk);color:var(--bk)">Backup, not cabled</span>` : ""}</div></div>`
     )
     .join("")}</div></div>`;
}
function siteWhere(s) {
  const what =
    s.key === "X-T6"
      ? "2 SHDSL links into the firewalls"
      : s.devices.filter((d) => !d.ghost && d.kind !== "ctrl").length +
        " network devices · " +
        s.endpoints.length +
        " connected hosts";
  if (/^X-/.test(s.key)) return what;
  if (PATH_SITES.includes(s.key))
    return (
      what +
      pageLink(NET.url.site(s.key)) +
      ` · <button type="button" data-pathfrom="${s.key}">Path from here to another site</button>`
    );
  return what + pageLink(NET.url.site(s.key));
}
function renderSite(s) {
  head(
    s.ghost ? "Site without a port mapping" : s.key === "X-T6" ? "External system" : s.grp,
    s.title,
    "",
    s.c,
    siteWhere(s)
  );
  const wan = links.filter((l) => l.inter && !l.backup && (l.a.site === s || l.b.site === s));
  const ipRows = Object.entries(DATA.ip)
    .filter(([, v]) => v.site === s.key)
    .sort((a, b) => a[1].ip.localeCompare(b[1].ip, undefined, { numeric: true }));
  const logic = siteLogicalHtml(s),
    shown = s.devices.filter((d) => d.kind !== "ctrl" || mode !== "physical");
  pbody.innerHTML = `${logic}<div class="sec"><h4>${s.key === "X-T6" ? "External system" : "Network devices"}</h4><div class="devlist">${shown
    .map(
      (d) =>
        `<button type="button" data-dev="${esc(d.name)}" style="--c:${css(KIND[d.kind].color)}"><span>${esc(d.name)}</span><code>${esc(d.ip || "")}</code></button>`
    )
    .join("")}</div></div>
   ${cableList(s)}
   ${
     wan.length
       ? `<div class="sec"><h4>Links leaving this site</h4><div class="rows">${wan
           .map((l) => {
             const mine = l.a.site === s ? [l.a, l.pa, l.b, l.pb] : [l.b, l.pb, l.a, l.pa];
             return `<div class="row" style="--rc:${css(C[l.cls])}"><span class="pt">${esc(mine[0].kind === "ext" ? "SHDSL" : mine[1] || "")}</span><div class="top"><button class="dst" type="button" data-dev="${esc(mine[2].name)}">${esc(mine[2].name)}</button><span class="dp">⇢ ${esc(mine[3] || "")}</span></div><div class="meta"><span>from ${esc(mine[0].name)}</span>${l.row.link ? `<span class="tag">${esc(l.row.link)}</span>` : ""}</div>${l.row.note ? `<div class="note">${esc(l.row.note)}</div>` : ""}</div>`;
           })
           .join("")}</div></div>`
       : ""
   }
   ${ipRows.length ? `<div class="sec"><h4>Addresses at this site (${ipRows.length})</h4><div class="scroll"><table class="tbl"><thead><tr><th>Name</th><th>IP</th><th>VLAN</th><th>Runs</th></tr></thead><tbody>${ipRows.map(([n, v]) => `<tr><td>${esc(n)}</td><td>${esc(v.ip)}</td><td>${esc(v.vlan ?? "")}</td><td>${esc(v.comp)}</td></tr>`).join("")}</tbody></table></div></div>` : ""}`;
}
/* the port picked last keeps its mark when a live update redraws the sheet */
let pickedPort = null;
function markPort() {
  if (!pickedPort) return null;
  pbody.querySelectorAll(".sel").forEach((x) => x.classList.remove("sel"));
  const { i } = pickedPort,
    fb = pbody.querySelector(`[data-port="${i}"]`),
    row = pbody.querySelector("#r" + i);
  if (fb) fb.classList.add("sel");
  if (!row) return null;
  if (row.style.display === "none") {
    if (filterWas == null) filterWas = portFilter;
    portFilter = row.dataset.st === "Active" ? "live" : row.dataset.st;
    applyFilter();
  }
  row.classList.add("sel");
  return row;
}
function highlightPort(d, i) {
  const p = d.ports[i];
  clearHL();
  setDim(true);
  pickedPort = { d, i };
  const row = markPort();
  // at once: a live update redraws the sheet and would stop a smooth scroll half way
  if (row) row.scrollIntoView({ block: "nearest" });
  if (p._cable && mode !== "logical") TRACE.keep([p._cable]);
  else if (p.st === "Backup") lightDevice(d); // no cable to follow: the picture stays that of the device
  else if (p._link) hlCurve(p._link.curve, WHITE, p._link.inter);
  else if (p._ep) hlCurve(hostCurve(p._ep, d, p), WHITE, false);
}
/* a device with everything that is plugged into it */
function lightDevice(o) {
  ring.visible = false;
  hlFrame(o, PLAIN ? 0x006eb8 : WHITE);
  for (const p of o.ports) {
    if (p.st !== "Active") continue;
    if (p._cable && mode !== "logical") continue; // these are lit together, below
    if (p._link) {
      // in the colour it has now: a link that is down stays red under the highlight
      if (p._link.obj.visible) hlCurve(p._link.curve, p._link.obj.material.color.getHex(), p._link.inter);
    } else if (p._ep && mode === "physical") hlCurve(hostCurve(p._ep, o, p), p._ep.color, false, true);
  }
  if (mode !== "logical") TRACE.keep(cablesOf(o).filter((c) => !c.L || c.L.obj.visible));
  else {
    const mine = logicLinks.filter((l) => l.a === o || l.b === o);
    for (const l of mine) hlCurve(l.curve, l.color, l.inter);
    showLL(mine);
  }
}
/* something in the site on screen that is already in view does not need the camera to move: with the
   whole site in the picture, both ends of its cables are too */
function inSight(o, p) {
  if (nearSite !== o.site || camera.position.distanceTo(p) > 60) return false;
  const v = p.clone().project(camera),
    x = ((v.x + 1) / 2) * innerWidth,
    y = ((1 - v.y) / 2) * innerHeight,
    wide = innerWidth > 860;
  const left = wide ? $("#rail").getBoundingClientRect().right : 0,
    right = wide ? $("#panel").offsetLeft : innerWidth,
    foot = wide ? innerHeight - 60 : $("#panel").offsetTop;
  return v.z < 1 && x > left + 40 && x < right - 40 && y > 90 && y < foot;
}
function select(o, opts) {
  opts = opts || {};
  if (o.isLink) return selectLink(o, opts);
  if (mode === "failure" && o.net && o.kind !== "ext" && !opts.inspect) return runFailure(o);
  clearFail();
  if (opts.inspect && mode === "failure") setMode("physical");
  stopFlow();
  if (o.hidden && mode !== "logical") setMode("logical");
  if (!o.devices && !o.net && mode === "logical" && o.site.key !== "X-T6") setMode("physical");
  if (mode === "logical" && o.twin && !o.primary) o = o.twin;
  current = o;
  pickedPort = null;
  clearHL();
  panel.classList.add("open");
  $("#hint").style.opacity = 0;
  FIND.close();
  document
    .querySelectorAll("#sites button")
    .forEach((b) => b.classList.toggle("on", b.dataset.site === (o.site ? o.site.key : o.key)));
  $("#rail").classList.remove("open");
  if (o.devices) {
    // site
    renderSite(o);
    setDim(false);
    ring.visible = false;
    if (!opts.stay) flyTo(o.center, Math.max(34, o.size * 1.9));
  } else if (o.net) {
    if (filterWas != null) [portFilter, filterWas] = [filterWas, null];
    renderDevice(o);
    setDim(true);
    const P = curPos(o);
    lightDevice(o);
    // keep the whole tower in the middle, so the labels on both sides of it have room
    if (!opts.stay && !inSight(o, P))
      flyTo(new THREE.Vector3(o.site.pos[0], P.y, P.z), o.site.endpoints.length > 12 ? 30 : 21);
  } else {
    renderEndpoint(o);
    setDim(true);
    ring.visible = true;
    ring.position.set(o.pos.x, 0.12, o.pos.z);
    ring.scale.setScalar(0.55);
    TRACE.keep(cablesOf(o));
    if (!opts.stay && !inSight(o, o.pos)) flyTo(o.pos, 22);
  }
  pbody.scrollTop = 0;
  controls.autoRotate = false;
  $("#tSpin").setAttribute("aria-pressed", "false");
}
function closePanel() {
  panel.classList.remove("open");
  current = null;
  clearHL();
  stopFlow();
  clearFail();
  setDim(false);
  ring.visible = false;
  document.querySelectorAll("#sites button.on").forEach((b) => b.classList.remove("on"));
}
panel.addEventListener("click", (ev) => {
  const t = ev.target.closest("button");
  if (!t) return;
  if (t.id === "px") return closePanel();
  if (t.dataset.cable != null && current && current.cables) return selectCable(current.cables[+t.dataset.cable]);
  if (t.dataset.cli) return SIMX.open(devs[t.dataset.cli]);
  if (t.dataset.flow != null) return showFlow(+t.dataset.flow);
  if (t.dataset.flows != null) return showFlows();
  if (t.dataset.hop != null) {
    const d = devs[t.dataset.hop];
    if (d) flyTo(d.pos, 26);
    return;
  }
  if (t.dataset.fail) return runFailure(devs[t.dataset.fail]);
  if (t.dataset.pc) {
    pathSel.c = t.dataset.pc;
    pbody
      .querySelectorAll("[data-pc]")
      .forEach((x) => x.setAttribute("aria-pressed", x.dataset.pc === pathSel.c));
    return;
  }
  if (t.dataset.path) return runPath();
  if (t.dataset.pathfrom) {
    pathSel.a = t.dataset.pathfrom;
    if (pathSel.b === pathSel.a)
      pathSel.b = pathSel.a === "DC-ISMAILIA" ? "DC-PORTSAID" : "DC-ISMAILIA";
    return showFlows();
  }
  if (t.dataset.inspect) return select(devs[t.dataset.inspect], { inspect: true });
  if (t.dataset.failhome) return showFailHome();
  if (t.dataset.copy) {
    SHELL.copy(t.dataset.copy).then((ok) => {
      t.textContent = ok ? "Copied" : "Select the IP to copy";
      if (ok) setTimeout(() => (t.textContent = "Copy"), 1200);
    });
    return;
  }
  if (t.dataset.site) return select(sites[t.dataset.site]);
  if (t.dataset.dev) return select(devs[t.dataset.dev]);
  if (t.dataset.f) {
    portFilter = t.dataset.f;
    filterWas = null;
    return applyFilter();
  }
  if (t.dataset.port != null) return highlightPort(current, +t.dataset.port);
  if (t.dataset.go != null) {
    const p = current.ports[+t.dataset.go];
    return select(p._peer || p._ep);
  }
});
