/* The simulated packet on the 3D chart: the path the packet simulator worked out, drawn over the
   real sites and cables */
"use strict";

/* ------------------------------------------------------------------ packet on the 3D chart
   There is one forwarding engine (sim/engine.js) and this file does none of the forwarding: it
   sends a PDU through that engine and turns the events into the hops the panel and the chart
   show. So the chart, the simulator, the event list and the console can never disagree about a
   path, and a change made in any of them moves the packet here too. */
const PT = (() => {
  const E = NetEngine;
  const isSw = (o) => o.kind === "asw" || o.kind === "usw";
  const isFw = (o) => o.kind === "fw";
  const own = (d) => NETMODEL.own(d);
  const node = (d) => PKT.ensure().nodes.get(NETMODEL.nid(d));
  const ipOk = E.ipOk;
  const maskOf = E.maskOf;
  const longName = (k) => String(k).replace(/^G(?=\d)/, "GigabitEthernet").replace(/^Te(?=\d)/, "TenGigabitEthernet").replace(/^Lo(?=\d)/, "Loopback");
  const ifsOf = (d) => (node(d) || { ifs: new Map() }).ifs;
  const vrfKey = (d, i) => i.vrf;
  const VRF_NAME = { 0: "VPN 0 · transport", 1: "VPN 1 · service", 500: "VPN 500 · management" };
  const vrfLabel = (d, k) => (!d ? "" : isFw(d) ? "VDOM " + k : isSw(d) ? "global table" : VRF_NAME[k] || "VRF " + k);
  const startVrf = (d) => E.defaultVrf(node(d));
  function otherVrfWithRoute(d, vrf, dst) {
    const n = node(d);
    if (!n || !ipOk(dst)) return null;
    return [...n.rib.keys()].find((k) => k !== vrf && (PKT.net().lookup(n, k, dst) || {}).len) || null;
  }
  const devOf = (id) => devs[id] || null;

  /* one PDU through the engine, as the list of decisions made on the way there */
  function trace(opts) {
    const net = PKT.ensure();
    const dst = String(opts.dst || "").trim();
    if (!ipOk(dst)) return { ok: false, hops: [], why: "That is not an IPv4 address." };
    const src = opts.from.kind === "host" ? opts.from.ep.id : NETMODEL.nid(opts.from.dev);
    if (!net.nodes.get(src)) return { ok: false, hops: [], why: "That device is not in the design data." };
    const run = new E.Run(net);
    const f = run.send({ src, dst, vrf: opts.from.kind === "host" ? undefined : opts.vrf || startVrf(opts.from.dev), app: opts.app || "PING", dport: opts.dport, ttl: opts.ttl });
    run.drain();
    const evs = run.events.filter((e) => e.type !== "ARP" && !e.flood);
    const hops = [];
    const cab = (e) => {
      const o = e.outs[0],
        c = o && net.cables.get(o.cable);
      if (!c) return [];
      const fwd = c.a[0] === e.at && c.a[1] === o.port;
      const a = devs[fwd ? c.da : c.db],
        b = devs[fwd ? c.db : c.da];
      return a && b ? [{ d: a, port: o.port, to: b, toPort: o.toPort }] : [];
    };
    /* the member of a stack the frame came in on, so the envelope stands on the right box */
    const at = (e) => {
      const n = net.nodes.get(e.at),
        p = n && e.inPort && n.ports.get(e.inPort);
      return devOf((p && p.member) || e.at);
    };
    for (const e of evs) {
      const n = net.nodes.get(e.at),
        d = at(e);
      const outer = !!(e.fin && e.fin.ip && e.fin.ip.esp && !e.decap);
      const phase = outer ? "outer" : "inner";
      const says = e.in.concat(e.out).filter((x) => x[0] > 1).map((x) => x[1]);
      if (n.kind === "host" && !d) {
        hops.push({ kind: "host", dev: null, name: n.ep.name, ip: E.ipOk(dst) && e.st === "accept" ? dst : [...n.ifs.values()].map((i) => i.ip)[0], phase, endHost: n.ep, note: e.st === "origin" ? "the packet starts here" : e.st === "accept" ? "the destination host: the packet arrives here" : e.why });
        if (e.st === "accept" || e.st === "drop") break;
        continue;
      }
      if (e.st === "drop") {
        hops.push({ kind: "drop", dev: d, name: e.at, phase, inIf: e.inPort, inVrf: e.route ? e.route.vrf : null, note: e.why });
        break;
      }
      const inI = e.inPort ? net.ifFor(n, net.logical(n, e.inPort), e.fin ? e.fin.tag : null) : null;
      if (!e.route && e.st !== "accept") {
        hops.push({ kind: "l2", dev: d, name: e.at, phase, inIf: e.inPort, vlan: e.fin && e.fin.tag != null ? e.fin.tag : (net.swp(n, net.logical(n, e.inPort)) || {}).vlan, note: says.filter((x) => /MAC table|belongs to/.test(x)).join(" "), l2: cab(e) });
        continue;
      }
      const out = e.outIf ? n.ifs.get(e.outIf) : null,
        r = e.route;
      const inVrf = e.decap ? e.decap.vrf : r ? r.vrf : inI ? inI.vrf : null;
      const h = {
        kind: e.tunnel ? "tunnel" : "l3",
        dev: d,
        name: e.at,
        phase,
        inIf: inI ? inI.id : null,
        inIp: inI ? inI.ip : null,
        inI,
        outI: out,
        inVrf,
        route: r ? { net: r.net, len: r.len, code: r.code, via: e.nh === dst ? null : e.nh, iface: e.outIf, src: r.src, peer: r.origin, tloc: e.tunnel && e.tunnel.dst } : null,
        outIf: e.outIf || null,
        outIp: out ? out.ip : null,
        nextHop: e.nh || null,
        tloc: e.tunnel ? e.tunnel.dst : null,
        note: e.tunnel
          ? `The route came over OMP: encapsulated into the ${e.tunnel.color} IPsec tunnel to ${e.tunnel.dst}.`
          : e.decap
            ? "The tunnel ends here: decrypted and looked up again in " + vrfLabel(d, inVrf) + "."
            : e.st === "accept"
              ? "This is the device's own address: the packet is delivered."
              : "",
        l2: cab(e),
      };
      if (isFw(d) && inI && out) h.policy = `${inI.id} → ${out.id}`;
      if (e.policy) h.assumed = e.policy.assumed ? { kind: "policy", why: e.policy.why } : null;
      if (n.ha) h.ha = { peer: n.ha.peer };
      hops.push(h);
      if (e.st === "accept") break;
    }
    const reached = hops.length > 0 && hops[hops.length - 1].kind !== "drop" && evs.some((e) => e.st === "accept" && e.in.some((x) => /echo request|TCP SYN|UDP port/.test(x[1])));
    /* it got there; whether the answer came back is a separate, equally real question */
    const back = reached && f.status !== "ok" ? "The packet arrives, but the answer does not come back. " + f.why : "";
    return { ok: reached && !back, reached, hops, why: back || f.why, altVrf: null };
  }

  /* ---- the panel: pick the two ends, then walk it device by device */
  /* the picker: open the tracer and the whole chart is there to choose two ends from */
  const T = { src: null, dstEp: null, dst: "", vrf: "", step: -1, playing: false, res: null, picking: false, follow: false };
  const ptG = new THREE.Group();
  scene.add(ptG);
  /* the packet itself: an envelope, the way a packet tracer draws one, on a sprite so it
     always faces the camera and stays readable at any zoom */
  function envelopeTexture(ink) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    const r = (x, y, w, h, k) => {
      g.beginPath();
      g.moveTo(x + k, y);
      g.lineTo(x + w - k, y);
      g.quadraticCurveTo(x + w, y, x + w, y + k);
      g.lineTo(x + w, y + h - k);
      g.quadraticCurveTo(x + w, y + h, x + w - k, y + h);
      g.lineTo(x + k, y + h);
      g.quadraticCurveTo(x, y + h, x, y + h - k);
      g.lineTo(x, y + k);
      g.quadraticCurveTo(x, y, x + k, y);
      g.closePath();
    };
    g.shadowColor = "rgba(0,0,0,0.35)";
    g.shadowBlur = 8;
    g.fillStyle = ink === "drop" ? "#ffe9e7" : "#ffffff";
    r(12, 26, 104, 76, 10);
    g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = ink === "drop" ? "#c0392b" : "#0f7c8a";
    g.lineWidth = 6;
    g.stroke();
    g.beginPath();
    g.moveTo(16, 32);
    g.lineTo(64, 74);
    g.lineTo(112, 32);
    g.strokeStyle = ink === "drop" ? "#c0392b" : "#0f7c8a";
    g.lineWidth = 5;
    g.stroke();
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 4;
    return t;
  }
  const TEX_OK = envelopeTexture("ok"),
    TEX_DROP = envelopeTexture("drop");
  const ptPkt = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: TEX_OK, transparent: true, depthTest: false, depthWrite: false })
  );
  ptPkt.scale.set(2.7, 2.7, 1);
  ptPkt.renderOrder = 10;
  ptPkt.visible = false;
  scene.add(ptPkt);
  const ptHalo = new THREE.Mesh(
    new THREE.SphereGeometry(1.15, 18, 12),
    new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.32, blending: ADD, depthWrite: false })
  );
  ptHalo.visible = false;
  scene.add(ptHalo);
  let ptRun = null;

  /* ---- only the cables the packet uses stay on the chart while a trace is running */
  let ptHidden = null;
  function ptRestoreLinks() {
    if (!ptHidden) return;
    for (const [L, v] of ptHidden) if (L.obj) L.obj.visible = v;
    ptHidden = null;
  }
  /* a firewall pair's own inter-VLAN is part of what the pair needs, so it is never swept up
     with the unused cables: it stays on the chart whether or not this packet crosses it */
  function isHALink(L) {
    const s = [L.role, L.label, L.note].filter(Boolean).join(" ");
    return /(^|[^a-z])(ha|ha-link|heartbeat|hasync|sync)([^a-z]|$)/i.test(s);
  }
  function ptFilterLinks(used) {
    ptRestoreLinks();
    ptHidden = new Map();
    for (const L of links) {
      if (used.has(L) || isHALink(L) || !L.obj) continue;
      ptHidden.set(L, L.obj.visible);
      L.obj.visible = false;
    }
  }
  let ptMarks = [];
  function ptClearMarks() {
    for (const L of ptMarks) {
      if (L && L.el && L.el.parentNode) L.el.parentNode.removeChild(L.el);
      const i = typeof labelList !== "undefined" ? labelList.indexOf(L) : -1;
      if (i >= 0) labelList.splice(i, 1);
    }
    ptMarks = [];
  }

  /* the sites the packet never touches leave the chart too, platform and all */
  let ptSitesHidden = null,
    ptLabelsHidden = null;
  function siteGroupOf(s) {
    const pm = (typeof pick !== "undefined" ? pick : []).find((o) => o && o.userData && o.userData.obj === s);
    return pm ? pm.parent : null;
  }
  function ptRestoreSites() {
    if (ptSitesHidden) {
      for (const [g, v] of ptSitesHidden) if (g) g.visible = v;
      ptSitesHidden = null;
    }
    if (ptLabelsHidden) {
      for (const [L, v] of ptLabelsHidden) if (L) L.show = v;
      ptLabelsHidden = null;
    }
  }
  function ptFilterSites(used) {
    ptRestoreSites();
    ptSitesHidden = new Map();
    ptLabelsHidden = new Map();
    for (const k in sites) {
      if (used.has(k)) continue;
      const s = sites[k],
        g = siteGroupOf(s);
      if (g) {
        ptSitesHidden.set(g, g.visible);
        g.visible = false;
      }
      /* labels are shown by their own flag, not by their style: the render loop rewrites the
         style every frame, so switching the flag off is what actually hides them */
      const hide = (L) => {
        if (!L || !L.el || ptLabelsHidden.has(L)) return;
        ptLabelsHidden.set(L, L.show);
        L.show = false;
      };
      hide(s.label);
      (s.devices || []).forEach((d) => hide(d.label));
    }
  }
  /* every other view clears the highlight when it takes over: put the chart back then */
  const _clearHL0 = clearHL;
  clearHL = function () {
    _clearHL0();
    ptRestoreLinks();
    ptRestoreSites();
    ptClearMarks();
  };

  const devList = () =>
    Object.values(devs)
      .filter((d) => !d.hidden && !d.synth && !d.ghost && d.cfg)
      .sort((a, b) => a.name.localeCompare(b.name));

  const epOf = (o) => (o && o.conns ? { kind: "host", ep: o } : o && o.cfg ? { kind: "dev", dev: own(o) } : null);
  const epName = (e) => (e ? (e.kind === "host" ? e.ep.name : e.dev.name) : "");
  const epIp = (e) => (e ? (e.kind === "host" ? e.ep.ip : e.dev.ip) || "" : "");

  function openTracer() {
    stopFlow();
    clearFail();
    if (mode === "failure") setMode("physical");
    openPanel();
    clearHL();
    setDim(false);
    ptRestoreLinks();
    ptRestoreSites();
    T.res = null;
    T.step = -1;
    T.picking = true;
    T.src = null;
    T.dstEp = null;
    T.dst = "";
    T.vrf = "";
    head("Packet path", "Pick two ends on the chart", "", C.canal,
      "Click the source device or host, then the destination. The whole topology is here to pick from; the rest of it leaves the chart once the packet has a path.");
    renderPicker();
  }

  function pickRow(label, e, hint) {
    if (!e)
      return `<div class="ptpick ptempty"><span>${esc(hint)}</span></div>`;
    const d = e.kind === "dev" ? e.dev : null;
    const site = d ? d.site.title : e.ep.site ? e.ep.site.title : "";
    return `<div class="ptpick"><b>${esc(epName(e))}</b><span>${esc(epIp(e))}${site ? " · " + esc(site) : ""}</span>${
      d ? `<button type="button" class="ptx" data-unpick="1" aria-label="Choose another">×</button>` : ""
    }</div>`;
  }

  function renderPicker() {
    const src = T.src,
      dstE = T.dstEp;
    const d = src && src.kind === "dev" ? src.dev : null;
    let vrfHtml = "";
    if (d) {
      const ks = [...new Set([...ifsOf(d).values()].filter((i) => i.ip).map((i) => vrfKey(d, i)))].sort();
      if (!ks.length) ks.push("0");
      const want = T.vrf || startVrf(d);
      vrfHtml = `<div class="pick" style="margin-top:8px"><label for="ptVrf">From</label><select id="ptVrf">${ks
        .map((k) => `<option value="${esc(k)}"${k === want ? " selected" : ""}>${esc(vrfLabel(d, k))}</option>`)
        .join("")}</select></div>
        <p class="ptnote">${esc(vrfHint(d, want))}</p>`;
    }
    pbody.innerHTML = `
      <div class="sec"><h4>1 · Source</h4>${pickRow("Source", src, "click a device or a host on the chart")}${vrfHtml}</div>
      <div class="sec"><h4>2 · Destination</h4>${pickRow("Destination", dstE, "click the second device or host on the chart")}
        <div class="pick" style="margin-top:8px"><label for="ptAddr">Address</label><input id="ptAddr" type="text" inputmode="decimal" spellcheck="false" value="${esc(T.dst)}" placeholder="the address to trace to" /></div>
        <div class="filters" style="margin-top:9px"><button type="button" class="go" id="ptRun"${src && (dstE || T.dst) ? "" : " disabled"}>${T.res ? "Run again" : "Run"}</button><button type="button" class="chip" id="ptReset">Start again</button><button type="button" class="chip" id="ptSim">Open the simulator</button></div>
        <p class="ptnote">Firewall policies are permitted by assumption unless you added rules in the simulator.</p>
        <p class="lead" id="ptMsg">${src && dstE ? "Both ends chosen. Run it, or type another address first." : "The address is filled from the destination you pick; change it if you want a different host."}</p>
      </div>
      <div id="ptOut"></div>`;
    if ($("#ptVrf"))
      $("#ptVrf").addEventListener("change", () => {
        T.vrf = $("#ptVrf").value;
        const n = $(".ptnote");
        if (n) n.textContent = vrfHint(d, T.vrf);
      });
    $("#ptAddr").addEventListener("input", () => {
      T.dst = $("#ptAddr").value.trim();
      const b = $("#ptRun");
      if (b) b.disabled = !(T.src && (T.dstEp || T.dst));
    });
    $("#ptAddr").addEventListener("keydown", (e) => {
      if (e.key === "Enter") runTracer();
    });
    $("#ptRun").addEventListener("click", runTracer);
    $("#ptReset").addEventListener("click", openTracer);
    $("#ptSim").addEventListener("click", () => PKT.open());
    pbody.querySelectorAll("[data-unpick]").forEach((b) =>
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const sec = b.closest(".sec");
        if (sec && sec.querySelector("h4").textContent.startsWith("1")) T.src = null;
        else T.dstEp = null;
        T.res = null;
        T.picking = true;
        ptRestoreLinks();
        ptRestoreSites();
        clearHL();
        setDim(false);
        renderPicker();
      })
    );
  }

  /* what each table on this device is for, so the VRF choice is never a mystery */
  function vrfHint(d, k) {
    if (isFw(d)) return "VDOM " + k + " on this firewall: each virtual domain keeps its own table.";
    if (k === "1") return "VPN 1 is where users and servers are: the site subnets, learned over OMP.";
    if (k === "0") return "VPN 0 carries the tunnels. It holds the transport addresses only, so a user address usually has no route here.";
    if (k === "500") return "VPN 500 is device management.";
    return "VRF " + k + " on this device.";
  }

  /* a click on the chart chooses an end while the tracer is picking */
  const _select0 = select;
  select = function (o) {
    if (T.picking) {
      const e = epOf(o);
      if (e) {
        if (!T.src) {
          T.src = e;
          if (!T.vrf && e.kind === "dev") T.vrf = startVrf(e.dev);
          if (!T.dst) T.dst = "";
        } else if (!T.dstEp) {
          T.dstEp = e;
          T.dst = epIp(e);
        } else {
          T.dstEp = e;
          T.dst = epIp(e);
        }
        renderPicker();
        const again = $("#ptAddr");
        if (again && T.src && T.dstEp) again.focus();
        return;
      }
    }
    _select0(o);
  };

  function runTracer() {
    const src = T.src;
    const dst = ($("#ptAddr") ? $("#ptAddr").value : T.dst).trim();
    if (!src || !dst) return;
    T.dst = dst;
    T.vrf = $("#ptVrf") ? $("#ptVrf").value : T.vrf;
    T.picking = false;
    head("Packet path", "The path the configuration gives it", dst, C.canal,
      "Step it device by device. Only what this packet touches is left on the chart.");
    const r = trace({ from: src, dst, vrf: T.vrf || undefined });
    /* a trace that starts in the wrong table of the source device is the commonest stop: if
       another table there would have carried it, offer that one instead of leaving him to guess */
    if (!r.ok && !r.altVrf && src.kind === "dev") {
      const alt = otherVrfWithRoute(src.dev, T.vrf || "0", dst);
      if (alt) {
        r.altVrf = alt;
        r.why += " It does in " + vrfLabel(src.dev, alt) + ".";
      }
    }
    T.res = r;
    T.step = r.hops.length ? 0 : -1;
    T.follow = false;
    renderTrace();
    paintPath();
    goto(0);
  }

  const CODE_TXT = E.CODE;
  const codeColor = (c) => (c === "C" ? "#2f6f4f" : c === "S" ? "#7a4fc0" : c === "O" || c === "E2" ? "#0f7c8a" : "#c07a00");
  function hopRow(h, i) {
    if (h.kind === "host")
      return `<div class="step" id="ptS${i}" data-step="${i}"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">${esc(h.name)}</b><span class="inst">host</span></div>
        <div class="io">${esc(h.ip || "")}</div><div class="rm">${esc(h.note || "")}</div></div>`;
    if (h.kind === "l2")
      return `<div class="step" id="ptS${i}" data-step="${i}"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">${esc(h.name)}</b><span class="inst">VLAN ${esc(h.vlan)}</span></div>
        <div class="io">${esc(h.inIf || "")} · layer 2</div><div class="rm">${esc(h.note || "")}</div></div>`;
    if (h.kind === "gap")
      return `<div class="step" id="ptS${i}" data-step="${i}" style="border-color:#c98a00"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">underlay</b><span class="inst" style="--vc:#c98a00">not in the workbook</span></div>
        <div class="io">${esc(h.note || "")}</div></div>`;
    if (h.kind === "drop")
      return `<div class="step" id="ptS${i}" data-step="${i}" style="border-color:#c0392b"><span class="n">${i + 1}</span>
        <div class="top"><b class="dst">${esc(h.name)}</b><span class="inst" style="--vc:#c0392b">dropped</span></div>
        <div class="io">${esc(h.inIf || "")}${h.inVrf ? " · " + esc(vrfLabel(h.dev, h.inVrf)) : ""}</div><div class="rm">${esc(h.note || "")}</div></div>`;
    const r = h.route,
      rt = r ? `<span class="inst" style="--vc:${codeColor(r.code)}">${r.code} ${esc(r.net)}/${r.len}</span>` : "";
    const ph = h.phase === "outer" ? `<span class="inst" style="--vc:#8a6d3b">underlay</span>` : "";
    const asm = h.assumed ? `<span class="inst" style="--vc:#c98a00">assumed ${esc(h.assumed.kind)}</span>` : "";
    const haT = h.ha ? `<span class="inst" style="--vc:#6b7f9b">HA: ${esc(h.ha.peer)} standby</span>` : "";
    return `<div class="step" id="ptS${i}" data-step="${i}"><span class="n">${i + 1}</span>
      <div class="top"><button class="dst" type="button" data-dev="${esc(h.name)}">${esc(h.name)}</button>
      <span class="inst">${esc(vrfLabel(h.dev, h.inVrf))}</span>${rt}${ph}${asm}${haT}</div>
      <div class="io">${esc(h.inIf || "—")}${h.inIp ? " " + esc(h.inIp) : ""} → ${esc(h.outIf || "—")}${h.outIp ? " " + esc(h.outIp) : ""}</div>
      <div class="rm">${esc(h.kind === "tunnel" ? "encapsulate · " + (h.tloc || "") : h.kind === "decap" ? "decapsulate" : r && r.via ? "next hop " + r.via : h.note || "")}</div></div>`;
  }
  function mask(l) {
    return maskOf(l);
  }
  function cfgLines(h) {
    const L = [];
    const d = h.dev;
    if (!d) return L;
    const fw = isFw(d);
    const blk = (i) => {
      if (!i) return;
      if (fw) {
        L.push('config system interface', '  edit "' + i.k + '"');
        if (i.vdom) L.push('    set vdom "' + i.vdom + '"');
        if (i.ip) L.push("    set ip " + i.ip + " " + mask(i.len));
        L.push("  next", "end");
        return;
      }
      L.push("interface " + longName(i.k));
      if (isSw(d)) {
        if (i.mode === "trunk") {
          L.push(" switchport mode trunk");
          L.push(" switchport trunk allowed vlan " + (i.allowed === "all" ? "all" : [...(i.allowed || [])].sort((a, b) => a - b).join(",")));
        } else if (i.mode === "access") L.push(" switchport mode access", " switchport access vlan " + i.vlan);
        else if (i.mode === "routed") L.push(" no switchport");
      }
      if (i.vrf) L.push(" vrf forwarding " + i.vrf);
      if (i.ip) L.push(" ip address " + i.ip + " " + mask(i.len));
      if (i.shut) L.push(" shutdown");
    };
    if (h.inIf && h.dev) blk(ifsOf(d).get(h.inIf));
    const r = h.route;
    if (r) {
      if (r.code === "C") L.push("! " + r.net + "/" + r.len + " is connected on " + longName(r.iface || h.outIf || ""));
      else if (r.code === "S")
        L.push(fw ? "config router static · dst " + r.net + "/" + r.len + " gateway " + r.via : "ip route " + (h.inVrf && h.inVrf !== "0" ? "vrf " + h.inVrf + " " : "") + r.net + " " + mask(r.len) + " " + r.via);
      else if (r.code === "O" || r.code === "E2") L.push("! " + r.net + "/" + r.len + " learned over OSPF" + (r.peer ? " from " + r.peer : ""));
      else if (r.code === "m") L.push("! " + r.net + "/" + r.len + " learned over OMP from " + (r.peer || "another edge") + ", tunnel to " + (r.tloc || ""));
    }
    if (h.outIf && h.outIf !== h.inIf) blk(ifsOf(d).get(h.outIf));
    return L;
  }
  function provTag(src) {
    if (!src) return "";
    const map = { LLD: ["from the LLD", "#8a6d3b"], "/31": ["from the /31", "#7a4fc0"], "IP list": ["IP list gateway", "#1c8fb8"] };
    const m = map[src] || [src, "#7f9bbd"];
    return `<span class="inst" style="--vc:${m[1]}">${esc(m[0])}</span>`;
  }
  function renderDetail(i) {
    const box = $("#ptDetail");
    if (!box) return;
    const h = T.res.hops[i];
    if (!h) {
      box.innerHTML = "";
      return;
    }
    const d = h.dev;
    let html = `<div class="sec"><h4>Step ${i + 1} of ${T.res.hops.length}${d ? " · " + esc(d.name) : ""}</h4>`;
    if (h.kind === "host") html += `<p class="lead">${esc(h.name)} · ${esc(h.ip || "")}. ${esc(h.note || "")}</p>`;
    else if (h.kind === "l2")
      html += `<p class="lead">${esc(h.note || "")}. The frame crosses ${h.l2 ? h.l2.length : 0} cable(s) inside VLAN ${esc(h.vlan)} and leaves the switch towards the router that holds the gateway.</p>`;
    else if (h.kind === "drop") html += `<p class="lead"><b>Dropped here.</b> ${esc(h.note || "")}</p>`;
    else if (h.kind === "decap" || h.kind === "gap") html += `<p class="lead">${esc(h.note || "")}</p>`;
    else {
      const r = h.route,
        inI = h.inIf ? ifsOf(d).get(h.inIf) : null,
        outI = h.outIf ? ifsOf(d).get(h.outIf) : null;
      html += `<table class="nw">
        <tr><td>In</td><td>${esc(h.inIf || "—")}${h.inIp ? " · " + esc(h.inIp) : ""} ${provTag(inI && inI.src)}</td></tr>
        <tr><td>${isFw(d) ? "VDOM" : "VRF"}</td><td>${esc(vrfLabel(d, h.inVrf))}</td></tr>`;
      if (r)
        html += `<tr><td>Lookup</td><td><b>${esc(r.code === "A" ? "assumed route" : CODE_TXT[r.code] || r.code)}</b> ${esc(r.net)}/${r.len}${r.via ? " via " + esc(r.via) : ""} ${provTag(r.src)}</td></tr>
                 <tr><td>Match</td><td>${esc(r.len === 0 ? "default route" : "longest prefix for " + T.dst)}${r.code === "C" ? ", directly connected" : ""}</td></tr>`;
      if (h.outIf) html += `<tr><td>Out</td><td>${esc(h.outIf)}${h.outIp ? " · " + esc(h.outIp) : ""} ${provTag(outI && outI.src)}</td></tr>`;
      if (h.nextHop) html += `<tr><td>Next hop</td><td>${esc(h.nextHop)}</td></tr>`;
      if (h.kind === "tunnel") html += `<tr><td>Tunnel</td><td>IPsec to ${esc(h.tloc || "")} — the underlay below carries it</td></tr>`;
      if (h.policy) html += `<tr><td>Policy</td><td>${esc(h.policy)} — ${h.assumed && h.assumed.kind === "policy" ? "<b>assumed to permit</b>: the FortiGate policy table is not loaded" : "permitted by a rule"}</td></tr>`;
      if (h.ha)
        html += `<tr><td>HA pair</td><td>${esc(h.name)} and ${esc(h.ha.peer)} are one HA cluster sharing one configuration. The packet goes through <b>${esc(h.name)}</b>; ${esc(h.ha.peer)} is the standby member and carries nothing.</td></tr>
                 <tr><td>HA link</td><td>${
                   T.haLinks && T.haLinks.length
                     ? T.haCrossed && T.haCrossed.length
                       ? "the inter-VLAN between the two firewalls is the HA link on the chart, and this packet crosses it"
                       : "the inter-VLAN between the two firewalls is the HA link on the chart. The packet does not cross it: that VLAN carries firewall-to-firewall state sync, not the data path"
                     : "the workbook has no inter-VLAN between the two firewalls: no cable between them, no port on either unit, no VLAN tag. Nothing is drawn, and the packet crosses nothing, because there is no HA link in the data"
                 }.</td></tr>`;
      if (h.assumed) html += `<tr><td>Assumed</td><td><b>${esc(h.assumed.kind)}</b> — ${esc(h.assumed.why)}</td></tr>`;
      html += `</table>`;
      if (h.note) html += `<p class="lead" style="margin-top:6px">${esc(h.note)}</p>`;
      const lines = cfgLines(h);
      if (lines.length) html += `<div class="ptcfg"><h5>The configuration that decided it</h5><pre>${esc(lines.join("\n"))}</pre></div>`;
    }
    html += `</div>`;
    box.innerHTML = html;
  }
  function renderTrace() {
    const out = $("#ptOut");
    if (!out) return;
    const r = T.res;
    if (!r) {
      out.innerHTML = "";
      return;
    }
    const n = r.hops.length;
    out.innerHTML = `<div class="sec"><h4>${r.ok ? "Delivered" : "It stops short"}</h4>
      <p class="lead" id="ptVerdict">${r.ok ? "<b>" + esc(T.dst) + "</b> is reachable in " + n + " steps, and the answer comes back." : (r.reached ? "" : "<b>Dropped.</b> ") + esc(r.why)}</p>
      ${r.altVrf ? `<div class="filters" style="margin-top:6px"><button type="button" class="chip" id="ptAlt">Trace it from ${esc(vrfLabel(T.src && T.src.kind === "dev" ? T.src.dev : null, r.altVrf))}</button></div>` : ""}
      <p class="ptnote">Only the cables this packet uses are on the chart. The envelope moves along them as you step.</p>
      <div class="rows" id="ptRows">${r.hops.map(hopRow).join("")}</div>
      <div class="filters" style="margin-top:9px"><button type="button" class="chip" id="ptPrev">← Back</button><button type="button" class="go" id="ptNext">Next →</button><button type="button" class="chip" id="ptPlay">Play</button><button type="button" class="chip" id="ptAgain">Change the ends</button></div>
      <div id="ptDetail"></div>
      <p class="ptend" id="ptEnd"></p></div>`;
    $("#ptNext").addEventListener("click", () => goto(T.step + 1));
    $("#ptPrev").addEventListener("click", () => goto(T.step - 1));
    $("#ptPlay").addEventListener("click", play);
    $("#ptAgain").addEventListener("click", openTracer);
    if ($("#ptAlt"))
      $("#ptAlt").addEventListener("click", () => {
        T.vrf = T.res.altVrf;
        const sel = $("#ptVrf");
        if (sel && [...sel.options].some((o) => o.value === T.vrf)) sel.value = T.vrf;
        runTracer();
      });
    $("#ptRows").addEventListener("click", (e) => {
      const row = e.target.closest("[data-step]");
      if (row) goto(+row.dataset.step);
      const dv = e.target.closest("[data-dev]");
      if (dv) {
        const d = devs[dv.dataset.dev];
        if (d) select(d);
      }
    });
    renderDetail(T.step);
  }
  function goto(i) {
    if (!T.res || !T.res.hops.length) return;
    T.follow = true;
    T.step = Math.max(0, Math.min(T.res.hops.length - 1, i));
    pbody.querySelectorAll("#ptRows .step.sel").forEach((x) => x.classList.remove("sel"));
    const el = $("#ptS" + T.step);
    if (el) {
      el.classList.add("sel");
      el.scrollIntoView({ block: "nearest", behavior: REDUCED ? "auto" : "smooth" });
    }
    renderDetail(T.step);
    const h = T.res.hops[T.step];
    /* the end of a trace has to look like the end: the step control says so, and a dropped
       packet is red on the chart where it stopped, not only a line in the panel */
    const last = T.step >= T.res.hops.length - 1,
      dropped = h.kind === "drop" || (last && !T.res.ok);
    const nx = $("#ptNext"),
      pv = $("#ptPrev");
    if (nx) {
      nx.disabled = last;
      nx.textContent = last ? (dropped ? "Dropped" : "End of the path") : "Next →";
    }
    if (pv) pv.disabled = T.step <= 0;
    ptPkt.material.map = dropped ? TEX_DROP : TEX_OK;
    ptPkt.material.needsUpdate = true;
    ptHalo.material.color.setHex(dropped ? RED : GOLD);
    const endNote = $("#ptEnd");
    if (endNote)
      endNote.innerHTML = last
        ? dropped
          ? `The packet is dropped at <b>${esc(h.name || "")}</b>. Run again after a change, or change the ends.`
          : `The packet arrives. <b>Run again</b> after a change, or <b>change the ends</b>.`
        : "";
    /* the envelope travels along the cable itself: the drawn curve is sampled, so it follows
       the link instead of cutting across the chart between two devices */
    const cable = (a, b) => {
      const L = links.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
      const out = [];
      if (L && L.curve) {
        const n = L.inter ? 30 : 10;
        for (let i = 0; i <= n; i++) out.push(L.curve.getPoint(i / n));
      } else out.push(curPos(a).clone(), curPos(b).clone());
      return out;
    };
    const prevHop = T.res.hops[T.step - 1];
    let pts = [];
    if (h.l2 && h.l2.length) {
      pts = cable(h.l2[0].d, h.l2[0].to);
      for (let i = 1; i < h.l2.length; i++) {
        const seg = cable(h.l2[i].d, h.l2[i].to);
        for (const q of seg.slice(1)) pts.push(q);
      }
    } else if (h.dev && prevHop && prevHop.dev && prevHop.dev !== h.dev) {
      pts = cable(prevHop.dev, h.dev);
    } else if (h.dev) {
      pts = [curPos(h.dev).clone()];
    }
    /* the last row is the host itself, which has no node of its own: the envelope stays where
       it arrived instead of vanishing at the end of the trace */
    if (!pts.length && h.kind === "host" && ptPkt.visible) pts = [ptPkt.position.clone()];
    if (h.dev && pts.length) {
      const top = curPos(h.dev).clone();
      top.y += 1.1;
      pts.push(top);
    }
    if (h.dev) {
      ring.visible = true;
      if (ring.material && ring.material.color) ring.material.color.setHex(h.assumed ? AMB : WHITE);
      ring.position.copy(curPos(h.dev));
      ring.position.y += 0.05;
      if (pts.length) pts[pts.length - 1].y += 0.9;
    }
    const cables = h.l2 && h.l2.length ? h.l2.length : 1;
    const total = REDUCED ? 0.01 : Math.min(2.4, 0.9 * cables + 0.4);
    /* time-based, not sample-based: the envelope covers the same cable in the same time on a
       slow machine as on a fast one */
    if (pts.length > 1) {
      const cum = [0];
      let len = 0;
      for (let i = 1; i < pts.length; i++) {
        len += pts[i].distanceTo(pts[i - 1]);
        cum.push(len);
      }
      ptRun = { pts, cum, len, t: 0, dur: total };
    } else ptRun = null;
    /* stepping with Next or Play follows the packet; the first framing of the whole path is
       left alone so the whole route stays in view until he starts stepping */
    if (h.dev && T.follow) follow(h.dev);
    ptPkt.visible = ptHalo.visible = !!pts.length;
    if (pts.length) {
      ptPkt.position.copy(pts[0]);
      ptHalo.position.copy(pts[0]);
    }
  }
  function follow(dev) {
    if (!dev || !dev.pos) return;
    const off = camera.position.clone().sub(controls.target);
    const keep = Math.min(1, 120 / Math.max(1, off.length()));
    startTween(dev.pos.clone().add(off.multiplyScalar(Math.max(0.55, keep))), dev.pos.clone(), 700);
  }
  function play() {
    if (!T.res) return;
    T.playing = !T.playing;
    const b = $("#ptPlay");
    if (b) b.textContent = T.playing ? "Pause" : "Play";
    if (T.playing) goto(0);
  }
  function tick(dt) {
    if (T.playing && ptRun === null && T.res) {
      if (T.step < T.res.hops.length - 1) goto(T.step + 1);
      else {
        T.playing = false;
        const b = $("#ptPlay");
        if (b) b.textContent = "Play";
      }
      return;
    }
    if (!ptRun || !ptPkt.visible) return;
    ptRun.t += dt;
    const k = Math.min(1, ptRun.t / ptRun.dur),
      d = k * ptRun.len;
    let i = 0;
    while (i < ptRun.cum.length - 2 && ptRun.cum[i + 1] < d) i++;
    const a = ptRun.pts[i],
      b = ptRun.pts[i + 1];
    if (!b) {
      ptRun = null;
      return;
    }
    const span = ptRun.cum[i + 1] - ptRun.cum[i] || 1;
    ptPkt.position.lerpVectors(a, b, Math.max(0, Math.min(1, (d - ptRun.cum[i]) / span)));
    ptHalo.position.copy(ptPkt.position);
    if (k >= 1) ptRun = null;
  }
  function paintPath() {
    clearHL();
    setDim(false);
    if (!T.res) {
      ptFilterLinks(new Set(links));
      ptRestoreSites();
      return;
    }
    const seen = new Set();
    for (const h of T.res.hops)
      for (const s of h.l2 || []) {
        const L = links.find(
          (L) => (L.a === s.d && L.b === s.to) || (L.a === s.to && L.b === s.d)
        );
        if (!L || seen.has(L)) continue;
        seen.add(L);
        const c = L.curve || new THREE.LineCurve3(curPos(s.d), curPos(s.to));
        hlCurve(c, h.assumed ? AMB : GRN, L.inter);
      }
    /* the HA links the workbook has (if any) stay, and the panel says why the packet does not
       cross them: HA traffic is firewall to firewall, not data */
    T.haLinks = links.filter((L) => isHALink(L));
    T.haCrossed = T.haLinks.filter((L) => seen.has(L));
    /* an assumed hop is marked on the chart too, next to the device it happened at */
    ptClearMarks();
    /* a firewall that is one half of a pair says which half it is, so the pair never reads as
       one anonymous box */
    const marked = new Set();
    for (const h of T.res.hops) {
      if (!h.ha || !h.dev || !h.dev.twin || marked.has(h.dev.twin)) continue;
      marked.add(h.dev.twin);
      const L = addLabel(
        "lb-dev",
        `<b style="color:#4a5b73">standby</b><small>${esc(h.ha.peer)}</small>`,
        curPos(h.dev.twin).clone().add(new THREE.Vector3(0, 5.2, 0)),
        0x6b7f9b
      );
      ptMarks.push(L);
    }
    for (const h of T.res.hops) {
      if (!h.assumed || !h.dev) continue;
      const L = addLabel(
        "lb-dev",
        `<b style="color:#8a6d3b">assumed ${esc(h.assumed.kind)}</b><small>${esc(h.name)}</small>`,
        curPos(h.dev).clone().add(new THREE.Vector3(0, 5.2, 0)),
        AMB
      );
      ptMarks.push(L);
    }
    /* everything the packet does not touch comes off the chart while the trace is up */
    ptFilterLinks(seen);
    const siteKeys = new Set();
    for (const h of T.res.hops) if (h.dev && h.dev.site) siteKeys.add(h.dev.site.key);
    for (const h of T.res.hops) if (h.endHost && h.endHost.site) siteKeys.add(h.endHost.site.key);
    if (T.src) siteKeys.add(T.src.kind === "dev" ? T.src.dev.site.key : T.src.ep.site ? T.src.ep.site.key : "");
    if (T.dstEp) siteKeys.add(T.dstEp.kind === "dev" ? T.dstEp.dev.site.key : T.dstEp.ep.site ? T.dstEp.ep.site.key : "");
    ptFilterSites(siteKeys);
    const c = new THREE.Box3();
    for (const h of T.res.hops) if (h.dev) c.expandByPoint(curPos(h.dev));
    if (!c.isEmpty()) {
      const ctr = c.getCenter(new THREE.Vector3()),
        r = c.getSize(new THREE.Vector3()).length();
      startTween(
        ctr.clone().add(new THREE.Vector3(0.5, 0.72, 0.62).normalize().multiplyScalar(Math.max(70, r * 1.5))),
        ctr,
        1100
      );
    }
    /* the detail of a firewall hop says whether the pair's HA link was crossed, so it is
       re-rendered once the chart has worked that out */
    const curHop = T.res.hops[T.step];
    if (curHop && curHop.ha) renderDetail(T.step);
  }

  /* ---- a configuration change moves the path, or ends it: re-walk and say what changed */
  const seqOf = (r) => r.hops.filter((h) => h.dev && h.kind === "l3").map((h) => h.name);
  const sameSeq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  let chTimer = null;
  function configChanged() {
    if (!T.res || !T.src || !$("#ptOut")) return;
    const wasOk = T.res.ok,
      was = seqOf(T.res);
    const r = trace({ from: T.src, dst: T.dst, vrf: T.vrf || undefined });
    const now = seqOf(r);
    T.res = r;
    T.step = Math.min(Math.max(0, T.step), Math.max(0, r.hops.length - 1));
    renderTrace();
    paintPath();
    goto(T.step);
    if (!sameSeq(was, now) || wasOk !== r.ok) {
      const v = $("#ptVerdict");
      const msg = r.ok
        ? "The configuration changed: " + (was.length ? was.length + " → " : "") + now.length + " devices on the path now." + (was.join() !== now.join() ? " It no longer runs through " + was.filter((x) => !now.includes(x)).join(", ") + "." : "")
        : "The configuration changed and the packet no longer gets through: " + r.why;
      if (v) v.insertAdjacentHTML("afterend", `<p class="ptdiff">${esc(msg)}</p>`);
    }
  }
  const configTouched = () => {
    PKT.configChanged();
    clearTimeout(chTimer);
    chTimer = setTimeout(configChanged, 120);
  };
  window.ptConfigChanged = configTouched;

  /* a PDU from the simulator, on the chart */
  function show(p) {
    const n = PKT.ensure().nodes.get(p.src);
    if (!n) return;
    if (mode === "map") setMode("physical");
    openTracer();
    T.src = n.kind === "host" && n.ep ? { kind: "host", ep: n.ep } : { kind: "dev", dev: devs[n.id] };
    const e = eps.find((x) => x.ip === p.dst);
    T.dstEp = e ? { kind: "host", ep: e } : null;
    T.dst = p.dst;
    T.vrf = p.vrf && n.kind !== "host" ? p.vrf : "";
    renderPicker();
    runTracer();
  }

  const btn = $("#bTrace");
  if (btn) btn.addEventListener("click", () => PKT.open());

  return { open: openTracer, show, trace, tick, goto, configChanged, run: runTracer, result: () => T.res, state: () => T };
})();
/* the render loop looks for window.PT: a top-level const is not a property of window */
window.PT = PT;
