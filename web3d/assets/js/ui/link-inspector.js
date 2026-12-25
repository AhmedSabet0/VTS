/* Side panel for a clicked link or cable */
"use strict";

/* ---- clicking a link or a cable */
const LINKTXT = {
  vpn0: [
    "VPN 0 transport",
    "Carries the WAN side: TLOCs, the IPsec tunnels and the control connections. No user traffic is routed here.",
    "vpn0",
  ],
  vpn1: [
    "VPN 1 service",
    "User and server traffic between the edge and the firewall SERVICE VDOM, or the hand-off to GOV and Terminal 6.",
    "vpn1",
  ],
  vpn500: [
    "VPN 500 management",
    "Device management. Reaches the switch SVIs on VLAN 99 and the SD-WAN management VLANs.",
    "vpn500",
  ],
  service: [
    "Firewall service VLANs",
    "Po1 LACP trunk. The server VLANs reach their gateway on the firewall SERVICE VDOM.",
    "vpn1",
  ],
  l2: [
    "802.1Q trunk",
    "Layer 2 trunk. Each user VLAN ends on a CE subinterface, VLAN 99 is management.",
    "l2",
  ],
  ospf: [
    "OSPF underlay",
    "Routed /31 between DC underlay switches, OSPF 1 area 0. Carries the tunnels between DCs.",
    "ospf",
  ],
  mpls: [
    "mpls circuit",
    "The site CE to the Ismailia DC underlay switch. One of the two transport colors.",
    "vpn0",
  ],
  p1: [
    "private1 circuit",
    "The site CE to the Port Said (Cat A) or Suez (Cat B) underlay switch. The second transport color.",
    "vpn0",
  ],
  fw: [
    "Firewall hand-off",
    "Cascaded site behind a firewall. No SD-WAN edge on the far side.",
    "vpn1",
  ],
};
function cableRows(L) {
  const rows = [];
  for (const [m, p] of L.ends || [[L.a, L.row]]) rows.push([m, p]);
  return rows;
}
function cablesBetween(a, b) {
  const A = new Set([a, a.twin].filter(Boolean)),
    B = new Set([b, b.twin].filter(Boolean));
  return links.filter(
    (L) => !L.backup && ((A.has(L.a) && B.has(L.b)) || (B.has(L.a) && A.has(L.b)))
  );
}
function cableHtml(L) {
  const down = simLinkDown(L);
  return `<div class="sec"><h4>Cable${down ? ' · <span style="color:#ff6b5e">down in the simulation</span>' : ""}</h4><div class="rows">${cableRows(
    L
  )
    .map(
      ([
        m,
        p,
      ]) => `<div class="row" style="--rc:${css(linkColor(L))}"><span class="pt">${esc(p.p)}</span>
    <div class="top"><button class="dst" type="button" data-dev="${esc(m.name)}">${esc(m.name)}</button></div>
    <div class="meta">${p.role ? `<span>${esc(p.role)}</span>` : ""}${p.vlan != null ? `<span class="tag v">VLAN ${esc(p.vlan)}</span>` : ""}${p.link ? `<span class="tag">${esc(p.link)}</span>` : ""}${p.label ? `<span class="tag">${esc(p.label)}</span>` : ""}${p.knc ? `<span class="tag k">KNC ${esc(p.knc)}</span>` : ""}${p.loc ? `<span class="tag">${esc(p.loc)}</span>` : ""}${p._shut ? `<span class="tag e">admin down</span>` : ""}</div>${p.note ? `<div class="note">${esc(p.note)}</div>` : ""}</div>`
    )
    .join("")}</div></div>`;
}
const endsHtml = (L) =>
  `<div class="sec"><h4>Ends</h4><div class="devlist">${[L.a, L.b].map((d) => `<button type="button" data-dev="${esc(d.name)}" style="--c:${css(KIND[d.kind].color)}"><span>${esc(d.name)}</span><code>${esc(d.ip || "")}</code></button>`).join("")}</div></div>`;
function logicalLinkPanel(L, where) {
  const [t, d] = LINKTXT[L.cls] || ["Link", ""];
  head(t, shortName(L.a) + " ↔ " + shortName(L.b), "", L.color, where);
  const parts = String(L.label || "")
      .split(" · ")
      .filter(Boolean),
    cab = cablesBetween(L.a, L.b);
  pbody.innerHTML = `<div class="sec"><h4>What it carries</h4><p class="lead">${esc(d)}</p>${parts.length ? `<dl class="kv">${parts.map((x, i) => `<dt>${i ? "" : "Details"}</dt><dd>${esc(x)}</dd>`).join("")}</dl>` : ""}</div>
    ${endsHtml(L)}
    ${cab.length ? cab.map(cableHtml).join("") : `<div class="sec"><h4>Physical path</h4><p class="lead">No direct cable between these two. The traffic rides on the cables of the devices in between.</p></div>`}`;
  hlCurve(L.curve, L.color, true);
  showLL([L]);
}
function cablePanel(L, where) {
  head(
    "Cable · " +
      ({
        mpls: "MPLS",
        p1: "Private1",
        mgmt: "Management",
        fw: "Firewall",
        canal: "Underlay",
        lan: "Trunk / LAN",
      }[L.cls] || "Link"),
    shortName(L.a) + " " + (L.pa || "") + " ↔ " + shortName(L.b) + " " + (L.pb || ""),
    "",
    linkColor(L),
    where
  );
  pbody.innerHTML = cableHtml(L) + endsHtml(L);
  if (L.cable) TRACE.keep([L.cable]);
  else hlCurve(L.curve, WHITE, L.inter);
}
function selectLink(L, opts) {
  stopFlow();
  clearFail();
  current = L;
  clearHL();
  setDim(true);
  ring.visible = false;
  panel.classList.add("open");
  $("#hint").style.opacity = 0;
  $("#results").style.display = "none";
  $("#rail").classList.remove("open");
  document
    .querySelectorAll("#sites button")
    .forEach((b) => b.classList.toggle("on", b.dataset.site === L.a.site.key));
  const where =
    `<button type="button" data-site="${esc(L.a.site.key)}">${esc(L.a.site.title)}</button>` +
    (L.a.site !== L.b.site
      ? ` → <button type="button" data-site="${esc(L.b.site.key)}">${esc(L.b.site.title)}</button>`
      : "");
  if (L.logical) logicalLinkPanel(L, where);
  else cablePanel(L, where);
  pbody.scrollTop = 0;
  controls.autoRotate = false;
  $("#tSpin").setAttribute("aria-pressed", "false");
  // both ends of a cable inside the site on screen are in view already
  if (!opts.stay && !(L.cable && nearSite === L.a.site)) {
    const a = curPos(L.a),
      b = curPos(L.b);
    flyTo(a.clone().add(b).multiplyScalar(0.5), Math.max(24, Math.min(110, a.distanceTo(b) * 1.1)));
  }
}
