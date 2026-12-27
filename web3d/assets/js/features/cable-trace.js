/* Following one cable: point at it, at its port or at its row in the sheet, and it stands out from
   end to end with both ports named, while every other cable steps back. A click keeps it lit. */
"use strict";

const TRACE = (() => {
  const g = new THREE.Group();
  scene.add(g);
  const INK = 0x0d2740;
  const outline = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide }),
    dot = new THREE.MeshBasicMaterial({ color: 0xffffff }),
    dotLine = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide }),
    ballGeo = new THREE.SphereGeometry(0.075, 12, 8),
    ballLine = new THREE.SphereGeometry(0.105, 12, 8);
  let kept = [], // chosen with a click
    spares = [], // backup positions shown with it: where a cable would go, not where one is
    over = null, // under the pointer
    lit = [], // what is drawn now
    balls = [],
    tags = [],
    boxes = [],
    t = 0;

  const portName = (p) => String((p && p.p) || "");
  // the two ends of a cable, in words
  function ends(c) {
    const a = { at: c.pts[0], dev: shortName(c.a), port: portName(c.pa) };
    const b = c.L
      ? { at: c.pts[c.pts.length - 1], dev: shortName(c.b), port: portName(c.pb) }
      : { at: c.pts[c.pts.length - 1], dev: c.host.name, port: c.pa.dp && c.pa.dp !== "—" ? String(c.pa.dp) : "", host: true };
    return [a, b];
  }
  // a cable that is down stays red when it is traced
  const hexOf = (c) => (c.L && c.L.obj ? c.L.obj.material.color.getHex() : CABLING.colour(c));

  function wipe() {
    while (g.children.length) {
      const m = g.children.pop();
      if (m.userData.own) m.geometry.dispose();
    }
    for (const x of tags) x.el.remove();
    tags = [];
    boxes = [];
    balls = [];
  }
  function socket(p, hex) {
    const P = new DEVICE.Parts(),
      w = 0.25,
      h = 0.27,
      b = 0.035;
    for (const s of [-1, 1]) P.box(0, (s * h) / 2, 0, w + b, b, 0.03, hex).box((s * w) / 2, 0, 0, b, h, 0.03, hex);
    const m = new THREE.Mesh(P.build(), new THREE.MeshBasicMaterial({ vertexColors: true }));
    m.position.copy(p);
    m.position.z -= 0.08;
    m.userData.own = true;
    return m;
  }
  function tag(e, hex, off) {
    const el = document.createElement("div");
    el.className = "ctag" + (off ? " off" : "");
    el.style.setProperty("--c", css(hex));
    el.innerHTML = `${e.port ? `<b>${esc(e.port)}</b>` : ""}<span>${esc(e.dev)}</span>${off ? "<i>not connected</i>" : ""}`;
    labelsEl.appendChild(el);
    tags.push({ el, at: e.at, host: !!e.host, name: e.dev, w: el.offsetWidth, h: el.offsetHeight });
  }
  let drawn = []; // the backup positions on the screen now
  function draw(list, off) {
    wipe();
    lit = list;
    drawn = off || [];
    const few = list.length <= 4,
      named = new Set();
    for (const x of drawn) {
      // between two sites it is seen from far away
      const step = x.inter ? 2.4 : 0,
        line = DEVICE.dashes(x.curve, x.inter ? 0.17 : 0.066, INK, step),
        core = DEVICE.dashes(x.curve, x.inter ? 0.13 : 0.048, SPARE, step);
      line.material.side = THREE.BackSide;
      g.add(line, core);
      if (drawn.length > 3) continue;
      const [a, b] = x.ends;
      g.add(socket(a.at, SPARE));
      if (!b.host) g.add(socket(b.at, SPARE));
      for (const e of [a, b]) {
        // the far end keeps its plain name: only the empty port is not connected
        const k = e.dev + " " + (e.host ? "" : e.port);
        if (named.has(k)) continue;
        named.add(k);
        tag(e, SPARE, !e.host);
      }
    }
    for (const c of list) {
      const hex = hexOf(c),
        r = few ? 0.058 : 0.046;
      const core = new THREE.Mesh(DEVICE.pipe(c.pts, r, 8, 0xffffff), new THREE.MeshBasicMaterial({ color: hex }));
      const line = new THREE.Mesh(DEVICE.pipe(c.pts, r + (few ? 0.032 : 0.02), 8, 0xffffff), outline);
      // what a device or a rack hides of it shows through, faintly
      const ghost = new THREE.Mesh(core.geometry, new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.28, depthTest: false, depthWrite: false }));
      ghost.renderOrder = 4;
      core.userData.own = line.userData.own = true;
      g.add(line, core, ghost);
      if (!few) continue;
      for (const e of ends(c)) {
        if (!e.host) g.add(socket(e.at, hex));
        const k = e.dev + " " + (e.host ? "" : e.port);
        if (named.has(k)) continue;
        named.add(k);
        tag(e, hex);
      }
      if (REDUCED) continue;
      const n = Math.max(2, Math.round(c.curve.getLength() / 3.2));
      for (let i = 0; i < n; i++) {
        const b = new THREE.Mesh(ballGeo, dot);
        b.add(new THREE.Mesh(ballLine, dotLine));
        g.add(b);
        balls.push({ b, c, o: i / n });
      }
    }
  }
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  function show() {
    const want = over || kept,
      off = over ? [] : spares;
    hl.visible = !over || over === kept;
    setDim(over ? true : dimmed, true);
    if (!same(want, lit) || !same(off, drawn)) draw(want, off);
  }

  /* ---- the cable next to a point of the screen */
  const M = new THREE.Matrix4(),
    q = new THREE.Vector4();
  function at(x, y, reach) {
    if (!nearSite || !nearSite.cables || (mode !== "physical" && mode !== "failure")) return null;
    const W = innerWidth,
      H = innerHeight;
    M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    let best = null,
      far = reach;
    for (const c of nearSite.cables) {
      if (c.L ? !c.L.obj || !c.L.obj.visible : !nearSite.epLines || !nearSite.epLines.visible) continue;
      let px = 0,
        py = 0,
        ok = false;
      for (const p of c.pts) {
        q.set(p.x, p.y, p.z, 1).applyMatrix4(M);
        if (q.w <= 0.1) {
          ok = false;
          continue;
        }
        const sx = ((q.x / q.w + 1) / 2) * W,
          sy = ((1 - q.y / q.w) / 2) * H;
        if (ok) {
          const dx = sx - px,
            dy = sy - py,
            l = dx * dx + dy * dy || 1,
            k = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / l)),
            m = Math.hypot(px + dx * k - x, py + dy * k - y);
          if (m < far) {
            far = m;
            best = { c, depth: q.w };
          }
        }
        px = sx;
        py = sy;
        ok = true;
      }
    }
    return best;
  }

  /* ---- every frame: the tags stay at their ports, the dots run along the cable */
  const v3 = new THREE.Vector3();
  function tick(dt) {
    if (!lit.length && !drawn.length) return;
    t = (t + dt * 0.35) % 1000;
    for (const x of balls) x.b.position.copy(x.c.curve.getPointAt((x.o + (t * 6) / Math.max(4, x.c.curve.getLength())) % 1));
    const put = [];
    for (const x of tags) {
      v3.copy(x.at).project(camera);
      const on = v3.z < 1 && Math.abs(v3.x) < 1.05 && Math.abs(v3.y) < 1.05;
      x.el.style.display = on ? "" : "none";
      if (!on) continue;
      const sx = ((v3.x + 1) / 2) * innerWidth,
        sy = ((1 - v3.y) / 2) * innerHeight;
      let l = Math.max(8, Math.min(innerWidth - x.w - 8, sx - x.w / 2)),
        top = x.host ? sy + 24 : sy - x.h - 16;
      // two ends close together: the second tag moves on past the first
      for (let n = 0; n < 4; n++) {
        const hit = put.find((r) => l < r[2] + 4 && l + x.w > r[0] - 4 && top < r[3] + 4 && top + x.h > r[1] - 4);
        if (!hit) break;
        top = x.host ? hit[3] + 5 : hit[1] - x.h - 5;
      }
      put.push([l, top, l + x.w, top + x.h]);
      x.el.style.transform = `translate(${l.toFixed(1)}px,${top.toFixed(1)}px)`;
    }
    boxes = put;
  }

  return {
    group: g,
    at,
    tick,
    ends,
    // cables under the pointer; null when it leaves
    hover(list) {
      const next = list && list.length ? list.filter(Boolean) : null;
      if (!next && !over) return;
      if (next && over && same(next, over)) return;
      over = next && next.length ? next : null;
      show();
    },
    // off: backup positions to show beside them (spareOf)
    keep(list, off) {
      kept = list.filter(Boolean);
      spares = (off || []).filter(Boolean);
      over = null;
      show();
    },
    unpin() {
      kept = [];
      spares = [];
      over = null;
      hl.visible = true;
      if (lit.length || drawn.length) draw([]);
    },
    refresh() {
      if (lit.length || drawn.length) draw(lit.slice(), drawn);
    },
    boxes: () => boxes.slice(),
    // a device whose name is on a tag does not need its label as well
    names: (d) => tags.some((x) => !x.host && x.name === shortName(d)),
    get lit() {
      return lit;
    },
    get spare() {
      return drawn;
    },
  };
})();

// the cables of a device, and those of a host
const cablesOf = (o) => ((o.site && o.site.cables) || []).filter((c) => c.a === o || c.b === o || c.host === o);

/* ---- backup positions. The port mapping keeps ports for a cable that is moved there when its device
   fails. No cable is in them, so they are drawn as a broken line, together with the cable that does
   the work today. */
const backupsOf = (o) => links.filter((L) => L.backup && !L.inter && !L.casc && (L.a === o || L.b === o));
// the port a backup stands in for: "Backup of A-SW01 G1/0/24 (not connected)"
function primaryOf(d, p) {
  const m = /Backup of (?:([\w-]+) )?((?:G|T|Te|Port)[\d/]+|SFP)/.exec(p.note || "");
  if (!m) return null;
  const has = (x) => x.ports.find((q) => q !== p && q.st === "Active" && String(q.p).replace(/ \(.*\)$/, "") === m[2]);
  const stem = d.name.replace(/\d+$/, "");
  const near = d.site.devices.filter((x) => x.ports && (m[1] ? x.name.endsWith(m[1]) : x === d || x.name.replace(/\d+$/, "") === stem));
  // without a name it is this device, or the other member of its stack or pair
  near.sort((x, y) => (y === d) - (x === d));
  for (const x of near) {
    const q = has(x);
    if (q) return { d: x, p: q };
  }
  return null;
}
const spareCache = new Map();
function spareOf(d, p) {
  if (p.st !== "Backup" || (!p._ep && !p._peer)) return null;
  if (spareCache.has(p)) return spareCache.get(p);
  let curve = null;
  const t = p._peer,
    inter = t && t.site !== d.site;
  if (inter) curve = p._link && p._link.curve;
  else if (p._ep) curve = moveCurves([{ to: d, port: p, host: p._ep }]).get(0);
  else curve = p._link && !p._link.inter ? p._link.curve : moveCurves([{ to: d, port: p, peer: t, peerPort: p.dp }]).get(0);
  if (!curve) return null;
  const A = DEVICE.mouth(d, p).add(d.pos),
    B = t ? DEVICE.portAt(t, p.dp).add(t.pos) : curve.getPointAt(1);
  const x = {
    d,
    p,
    curve,
    inter,
    ends: [
      { at: A, dev: shortName(d), port: String(p.p) },
      t ? { at: B, dev: shortName(t), port: String(p.dp || "").replace(" (SFP)", ""), host: false, far: true } : { at: B, dev: p._ep.name, port: "", host: true },
    ],
  };
  spareCache.set(p, x);
  return x;
}
// the backup positions between this device and the others of its site
const sparesOf = (o) =>
  backupsOf(o).map((L) => {
    const p = DEVICE.portOf(L.a, L.pa);
    return p._link === L ? spareOf(L.a, p) : null;
  });

function selectCable(c) {
  if (c.L) return select(c.L, { stay: true });
  select(c.host, { stay: true });
  TRACE.keep([c]);
}

/* ---- the list of cables in the sheet of a site */
function cableList(s) {
  if (!s.cables || !s.cables.length || mode === "logical") return "";
  const row = (c) => {
    const [a, b] = TRACE.ends(c);
    return `<button type="button" class="cbl" data-cable="${s.cables.indexOf(c)}" style="--c:${css(CABLING.colour(c))}"><i></i><span>${esc(a.dev)}<code>${esc(a.port)}</code></span><span>${esc(b.dev)}<code>${esc(b.port)}</code></span></button>`;
  };
  const by = (a, b) => a.a.name.localeCompare(b.a.name) || a.a.ports.indexOf(a.pa) - b.a.ports.indexOf(b.pa);
  const cords = s.cords.slice().sort(by),
    runs = s.runs.slice().sort(by);
  return `<div class="sec cbls"><h4>Cables in this site (${s.cables.length})</h4><p class="lead">Point at a cable, a port or a row to follow it. Click to keep it lit.</p>${
    cords.length ? `<h5>Between devices (${cords.length})</h5>${cords.map(row).join("")}` : ""
  }${runs.length ? `<details${runs.length < 12 ? " open" : ""}><summary>To hosts (${runs.length})</summary>${runs.map(row).join("")}</details>` : ""}</div>`;
}

/* ---- pointing at a row, or at a port of the front panel, in the sheet */
function cableUnderRow(t) {
  if (!current || !t.closest) return null;
  const k = t.closest("[data-cable]");
  if (k && current.cables) return [current.cables[+k.dataset.cable]];
  if (mode === "logical" || !current.site || !current.site.cables) return null;
  if (current.net) {
    const f = t.closest("[data-port]"),
      r = f || t.closest(".row[id^=r]");
    if (!r) return null;
    const p = current.ports[f ? +f.dataset.port : +r.id.slice(1)];
    return p && p._cable ? [p._cable] : null;
  }
  const r = t.closest("[data-conn]");
  const cn = r && current.conns && current.conns[+r.dataset.conn];
  return cn && cn.port._cable ? [cn.port._cable] : null;
}
for (const ev of ["pointerover", "focusin"]) pbody.addEventListener(ev, (e) => e.pointerType !== "touch" && TRACE.hover(cableUnderRow(e.target)));
pbody.addEventListener("pointerleave", () => TRACE.hover(null));
pbody.addEventListener("focusout", () => TRACE.hover(null));

/* ---- colour by cable or by type */
function setCableColours(by) {
  CABLING.set(by);
  try {
    localStorage.setItem("nettwin.cables", by);
  } catch (e) {}
  paintCables();
  TRACE.refresh();
  drawLegend();
  if (current && current.cables) for (const b of pbody.querySelectorAll("[data-cable]")) b.style.setProperty("--c", css(CABLING.colour(current.cables[+b.dataset.cable])));
}
$("#hue").addEventListener("click", (e) => {
  const b = e.target.closest("[data-hue]");
  if (b) setCableColours(b.dataset.hue);
});
