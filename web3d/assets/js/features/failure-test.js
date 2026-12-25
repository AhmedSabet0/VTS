/* What one failed device cuts off, and the cable plan */
"use strict";

/* ---- failure test: what a single device failure cuts, and the cable plan that brings it back */
const failG = new THREE.Group();
scene.add(failG);
const RED = 0xff3b30,
  AMB = 0xffc857,
  GRN = 0x3ee58f;
let failState = null;
const netDevs = () => Object.values(devs).filter((d) => !d.hidden);
function reach(dead, extra) {
  const adj = new Map();
  const add = (a, b) => {
    if (a === dead || b === dead) return;
    (adj.get(a) || adj.set(a, []).get(a)).push(b);
    (adj.get(b) || adj.set(b, []).get(b)).push(a);
  };
  for (const L of links) if (!L.backup && !simLinkDown(L)) add(L.a, L.b);
  for (const d of netDevs()) if (d.twin && d.primary && d.kind !== "fw") add(d, d.twin);
  for (const [a, b] of extra || []) add(a, b);
  let root = devs["DC-ISMAILIA01-U-SW01"];
  if (root === dead) root = root.twin;
  const seen = new Set([root]),
    q = [root];
  while (q.length) {
    const x = q.pop();
    for (const y of adj.get(x) || [])
      if (!seen.has(y)) {
        seen.add(y);
        q.push(y);
      }
  }
  return seen;
}
function computeFailure(D) {
  const S = D.site,
    cands = S.devices.filter((d) => d !== D && d.kind === D.kind && !d.hidden);
  const steps = [],
    lostLinks = [],
    noSpare = [],
    extra = [],
    moved = new Map();
  const used = new Set();
  for (const p of D.ports) {
    if (p.st !== "Active" || !p.dst || p.dst === "—") continue;
    let hit = null;
    const pe = String(p.p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      inNote = new RegExp("(^|[^\\d/])" + pe + "(?![\\d/])"),
      tail = (x) => String(x).replace(/^G[12]\//, "");
    for (const c of cands) {
      const r = c.ports.find(
        (r) =>
          r.st === "Backup" &&
          r.dst === p.dst &&
          !used.has(r) &&
          (inNote.test(String(r.note || "")) || tail(r.p) === tail(p.p))
      );
      if (r) {
        used.add(r);
        hit = { c, r };
        break;
      }
    }
    if (p._link && !p._link.backup) lostLinks.push({ p, peer: p._peer });
    if (hit) {
      const farNew = hit.r.dp && hit.r.dp !== p.dp && hit.r.dp !== "—" ? hit.r.dp : null;
      steps.push({
        p,
        to: hit.c,
        r: hit.r,
        farNew,
        extraNote: /Needs|SFP module/i.test(hit.r.note || "")
          ? String(hit.r.note).replace(/^Backup of[^.]*\.\s*/, "")
          : "",
      });
      if (p._peer) extra.push([hit.c, p._peer]);
      if (p._ep) moved.set(p._ep, hit.c);
    } else if (p._ep || p._peer) noSpare.push(p);
  }
  const R0 = reach(D),
    R1 = reach(D, extra);
  const isoNow = netDevs().filter((d) => d !== D && !d.ghost && !R0.has(d)),
    isoAfter = isoNow.filter((d) => !R1.has(d));
  // a site whose only WAN edge (or only DC firewall) is gone is cut from the overlay even if its LAN is up
  const routers = S.devices.filter((d) => d.kind === "router"),
    fws = S.devices.filter((d) => d.kind === "fw");
  const cut =
    (D.kind === "router" && routers.length === 1) ||
    (D.kind === "fw" && fws.length === 1 && S.key.startsWith("DC-"));
  const hostState = (e, R, mv) => {
    if (mv && mv.has(e)) return "up";
    const ok = e.conns.some(
      (c) => c.port.st === "Active" && c.dev !== D && R.has(c.dev) && !simConnDown(c, e)
    );
    return ok ? (cut && e.site === S ? "cut" : "up") : "down";
  };
  const now = [],
    after = [],
    autoDual = [];
  for (const e of eps) {
    const a = hostState(e, R0, null),
      b = hostState(e, R1, moved);
    if (a !== "up") now.push({ e, st: a });
    if (b !== "up") after.push({ e, st: b });
    if (a === "up" && e.conns.some((c) => c.dev === D && c.port.st === "Active")) autoDual.push(e);
  }
  const degraded = lostLinks.filter((x) => x.peer && x.peer.kind !== "ghost" && R0.has(x.peer));
  return {
    D,
    steps,
    lostLinks,
    degraded,
    noSpare,
    isoNow,
    isoAfter,
    now,
    after,
    autoDual,
    cut,
    cands,
    moved,
  };
}
function autoNotes(F) {
  const D = F.D,
    k = D.site.key,
    out = [];
  if (D.kind === "router") {
    if (k === "DC-ISMAILIA")
      out.push(
        "The other Ismailia edge keeps all four TLOCs up. Service traffic moves to it by OSPF (cost 1 against 100). No action needed."
      );
    else if (k.startsWith("DC-"))
      out.push(
        "This DC has a single WAN edge. Its servers cannot be reached from other sites until the router is back. Sites keep their tunnels to the other DCs on both colors."
      );
    else
      out.push(
        "Single WAN edge at this site. The site is off the SD-WAN until the router is replaced. Devices on the local switch still see each other." +
          (k === "CC-ISMAILIA"
            ? " The backup path to GOV and Terminal 6 through the CC is also gone."
            : "")
      );
  }
  if (D.kind === "fw")
    out.push(
      D.twin
        ? "HA pair: the other FortiGate takes over both VDOMs. Links that are cabled only to the failed unit need the moves below."
        : k.startsWith("DC-")
          ? "Single firewall at this DC. Transport and service both pass through it, so the DC is cut off until it is back."
          : "Single firewall here."
    );
  if (D.kind === "usw")
    out.push(
      "Stack member: the other member keeps OSPF and the DC interconnect that lands on it. Sites cabled to this member lose that transport and carry on over the other color by themselves."
    );
  if (D.kind === "asw")
    out.push(
      D.twin
        ? "Stack member: dual-homed servers stay up on the other member. Single-homed devices have a reserved port on it."
        : "No second access switch covers these ports."
    );
  if (F.lostLinks.some((x) => x.peer && x.peer.kind === "ext"))
    out.push(
      F.steps.some((s) => s.p._peer && s.p._peer.kind === "ext") || D.site.key === "DC-ISMAILIA"
        ? "Terminal 6 keeps its other SHDSL link through the " +
            (D.site.key === "DC-ISMAILIA" ? "Control Center" : "Ismailia DC") +
            " firewall."
        : "Terminal 6 keeps its primary SHDSL link."
    );
  if (F.autoDual.length)
    out.push(
      `${F.autoDual.length} dual-homed ${F.autoDual.length === 1 ? "host stays" : "hosts stay"} up on the second link with no action.`
    );
  const tr = F.degraded.filter((x) => x.p._link.inter && /mpls|p1/.test(x.p._link.cls));
  if (tr.length)
    out.push(
      `${tr.length} ${tr.length === 1 ? "site runs" : "sites run"} on one transport until the cables are moved: ${tr.map((x) => x.peer.site.title).join(", ")}.`
    );
  return out;
}
function clearFail() {
  if (!failState) return;
  const F = failState;
  failState = null;
  while (failG.children.length) failG.children.pop().geometry.dispose();
  for (const [im, i, c] of F.paint) im.setColorAt(i, new THREE.Color(c));
  for (const im of F.ims) im.instanceColor.needsUpdate = true;
  for (const [mat, e, k, c] of F.mats) {
    mat.color.setHex(c);
    mat.emissive.setHex(e);
    mat.emissiveIntensity = k;
  }
  for (const L of links) if (!L.backup) L.obj.visible = mode === "physical" || mode === "failure";
  if (F.dark) DEVICE.look(F.dark, "up");
  applySim(); // repaint what the console has shut
}
function ringAt(pos, r, color) {
  const m = new THREE.Mesh(
    new THREE.RingGeometry(r, r + 0.22, 40),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.copy(pos);
  m.position.y -= 0.45;
  failG.add(m);
}
function frameAt(d, color) {
  const f = DEVICE.frame(d, color, 0.09);
  f.position.copy(d.pos);
  failG.add(f);
}
function runFailure(D) {
  if (!D || !D.net || D.hidden || D.kind === "ext") return;
  stopFlow();
  if (mode !== "failure") setMode("failure");
  clearFail();
  clearHL();
  unpaint(); // the test starts from the plain picture, not from the live colours
  const F = computeFailure(D);
  failState = F;
  F.paint = [];
  F.ims = new Set();
  F.mats = [];
  const tint = (d, c) => {
    F.mats.push([d.body, d.body.emissive.getHex(), d.body.emissiveIntensity, d.body.color.getHex()]);
    d.body.color.setHex(c);
    d.body.emissive.setHex(c);
    d.body.emissiveIntensity = 0.25;
    frameAt(d, c);
  };
  tint(D, RED);
  ringAt(D.pos, 3.4, RED);
  DEVICE.look(D, "down");
  F.dark = D;
  for (const d of F.isoNow) {
    const back = !F.isoAfter.includes(d);
    tint(d, back ? AMB : RED);
  }
  const afterSet = new Map(F.after.map((x) => [x.e, x.st]));
  for (const x of F.now) {
    const e = x.e;
    if (!e.im) continue;
    F.paint.push([e.im, e.idx, e.color]);
    F.ims.add(e.im);
    e.im.setColorAt(
      e.idx,
      new THREE.Color(afterSet.has(e) ? (afterSet.get(e) === "cut" ? 0xff8a3c : RED) : AMB)
    );
  }
  for (const im of F.ims) im.instanceColor.needsUpdate = true;
  for (const L of links) if (!L.backup && (L.a === D || L.b === D)) L.obj.visible = false;
  for (const s of F.steps) {
    const far = s.p._ep || s.p._peer;
    if (!far) continue;
    const a = far.pos,
      b = s.to.pos;
    let curve;
    if (far.site && far.site !== s.to.site) {
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.y = Math.max(a.y, b.y) + 6 + a.distanceTo(b) * 0.22;
      curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    } else curve = siteCurve(far, s.to);
    failG.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(curve, curve.type === "LineCurve3" ? 2 : 48, 0.13, 6, false),
        new THREE.MeshBasicMaterial({
          color: GRN,
          transparent: true,
          opacity: 0.95,
          blending: ADD,
          depthWrite: false,
        })
      )
    );
  }
  setDim(true);
  renderFailure(F);
  current = null;
  ring.visible = false;
  panel.classList.add("open");
  $("#results").style.display = "none";
  $("#rail").classList.remove("open");
  controls.autoRotate = false;
  $("#tSpin").setAttribute("aria-pressed", "false");
  pbody.scrollTop = 0;
  document
    .querySelectorAll("#sites button")
    .forEach((b) => b.classList.toggle("on", b.dataset.site === D.site.key));
  flyTo(D.pos, Math.max(34, Math.min(70, D.site.size * 1.7)));
}
function renderFailure(F) {
  const D = F.D,
    downNow = F.now.filter((x) => x.st === "down"),
    cutNow = F.now.filter((x) => x.st === "cut"),
    stillDown = F.after;
  head(
    "Failure test · device down",
    D.name,
    D.ip || "",
    RED,
    `Site: <button type="button" data-site="${esc(D.site.key)}">${esc(D.site.title)}</button> · <button type="button" data-inspect="${esc(D.name)}">Open its port list</button> · <button type="button" data-failhome="1">Test another device</button>`
  );
  const notes = autoNotes(F);
  const hostRow = (x) =>
    `<tr><td>${esc(x.e.name)}</td><td>${esc(x.e.ip || "")}</td><td>${esc(x.e.site.title)}</td></tr>`;
  const verdict =
    !F.now.length && !F.isoNow.length
      ? F.degraded.length
        ? "Nothing is isolated. Redundancy is reduced."
        : "Nothing is isolated."
      : !stillDown.length && !F.isoAfter.length
        ? "Everything comes back after the cable plan."
        : F.steps.length
          ? "The cable plan restores part of it. The rest waits for a replacement."
          : "No backup exists for this device. It has to be replaced.";
  pbody.innerHTML = `<p class="lead" style="font-size:14px;color:var(--text)">${verdict}</p>
   <div class="stats"><div class="stat" style="--c:#ff6b5e"><b>${F.now.length}</b><span>Hosts cut now</span></div><div class="stat" style="--c:var(--ok)"><b>${F.steps.length}</b><span>Cable moves</span></div><div class="stat" style="--c:${stillDown.length ? "#ff6b5e" : "var(--ok)"}"><b>${stillDown.length}</b><span>Cut after plan</span></div></div>
   ${notes.length ? `<div class="sec"><h4>What happens by itself</h4>${notes.map((n) => `<div class="warn low"><b>Automatic</b>${esc(n)}</div>`).join("")}</div>` : ""}
   ${
     F.steps.length
       ? `<div class="sec"><h4>Crisis plan · move these cables</h4><div class="rows">${F.steps
           .map(
             (s, i) => `<div class="step plan"><span class="n">${i + 1}</span>
      <div class="top"><span class="dst" style="text-decoration:none">${esc(s.p.dst)}</span>${s.p.label ? `<span class="tag">${esc(s.p.label)}</span>` : ""}${s.p.knc ? `<span class="tag k">KNC ${esc(s.p.knc)}</span>` : ""}${s.p.vlan != null ? `<span class="tag v">VLAN ${esc(s.p.vlan)}</span>` : ""}</div>
      <div class="io"><s>${esc(shortName(D))} ${esc(s.p.p)}</s> → <b>${esc(shortName(s.to))} ${esc(s.r.p)}</b></div>
      <div class="rm">${s.farNew ? `Far end moves too: ${esc(s.p.dst)} ${esc(s.p.dp || "")} → ${esc(s.farNew)}. ` : s.p.dp && s.p.dp !== "—" ? `Far end stays on ${esc(s.p.dp)}. ` : ""}${s.p._ep && s.p._ep.ip ? esc(s.p._ep.ip) + ". " : ""}${esc(s.extraNote)}</div></div>`
           )
           .join("")}</div></div>`
       : ""
   }
   ${
     downNow.length || cutNow.length || F.isoNow.length
       ? `<div class="sec"><h4>Cut right now</h4>${F.cut ? `<div class="warn"><b>${esc(D.site.title)} is off the WAN</b>Every host at the site loses the other sites. The local LAN keeps working.</div>` : ""}
      ${F.isoNow.length ? `<div class="devlist" style="margin:8px 0">${F.isoNow.map((d) => `<button type="button" data-inspect="${esc(d.name)}" style="--c:${F.isoAfter.includes(d) ? "#ff6b5e" : "var(--bk)"}"><span>${esc(d.name)}</span><code>${F.isoAfter.includes(d) ? "isolated" : "back after plan"}</code></button>`).join("")}</div>` : ""}
      ${F.now.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>Host</th><th>IP</th><th>Site</th></tr></thead><tbody>${F.now.map(hostRow).join("")}</tbody></table></div>` : ""}</div>`
       : ""
   }
   ${stillDown.length ? `<div class="sec"><h4>Still cut after the plan</h4><div class="warn"><b>No reserved port</b>These wait until ${esc(D.name)} is repaired or replaced.</div><div class="scroll" style="margin-top:8px"><table class="tbl"><thead><tr><th>Host</th><th>IP</th><th>Site</th></tr></thead><tbody>${stillDown.map(hostRow).join("")}</tbody></table></div></div>` : ""}
   ${F.degraded.length ? `<div class="sec"><h4>Links lost, the far end stays reachable</h4><div class="rows">${F.degraded.map((x) => `<div class="row" style="--rc:var(--bk)"><span class="pt">${esc(x.p.p)}</span><div class="top"><span class="dst">${esc(x.peer.name)}</span><span class="dp">⇢ ${esc(x.p.dp || "")}</span></div><div class="meta"><span>${esc(x.p.role || "")}</span>${F.steps.some((s) => s.p === x.p) ? `<span class="tag" style="border-color:var(--ok);color:var(--ok)">in the plan</span>` : `<span class="tag">no reserved port</span>`}</div></div>`).join("")}</div></div>` : ""}`;
}
function showFailHome() {
  stopFlow();
  if (mode !== "failure") setMode("failure");
  clearFail();
  openPanel();
  setDim(false);
  head(
    "What if it goes down",
    "Failure test",
    "",
    RED,
    "Click any router, firewall or switch in the scene, or pick one here. You get what is cut, what recovers by itself, and the cable moves that bring the rest back."
  );
  const pickList = [
    [
      "Ismailia DC",
      [
        "DC-ISMAILIA01-U-SW01",
        "DC-ISMAILIA01-U-SW02",
        "DC-ISMAILIA01-FW01",
        "DC-ISMAILIA01-CE01",
        "DC-ISMAILIA01-A-SW01",
        "DC-ISMAILIA01-A-SW02",
      ],
    ],
    [
      "Port Said DC",
      [
        "DC-PORTSAID01-U-SW01",
        "DC-PORTSAID01-FW01",
        "DC-PORTSAID01-CE01",
        "DC-PORTSAID01-A-SW01",
        "DC-PORTSAID01-A-SW03",
      ],
    ],
    ["Suez DC", ["DC-SUEZ01-U-SW02", "DC-SUEZ01-FW01", "DC-SUEZ01-CE01", "DC-SUEZ01-A-SW01"]],
    [
      "Control Center and sites",
      [
        "CC-ISMAILIA02-CE01",
        "CC-ISMAILIA02-FW01",
        "CC-ISMAILIA02-A-SW01",
        "BR-TOSSON-CE01",
        "BR-TOSSON-SW01",
        "BR-GOV-A-SW01",
      ],
    ],
  ];
  pbody.innerHTML = pickList
    .map(
      ([t, l]) =>
        `<div class="sec"><h4>${esc(t)}</h4><div class="devlist">${l
          .filter((n) => devs[n])
          .map(
            (n) =>
              `<button type="button" data-fail="${esc(n)}" style="--c:${css(KIND[devs[n].kind].color)}"><span>${esc(n)}</span><code>take down</code></button>`
          )
          .join("")}</div></div>`
    )
    .join("");
}
