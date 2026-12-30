/* Windows of the packet simulator: PDU information, devices, cables, complex PDUs and the
   connectivity check. Everything shown is read from the engine's tables and events. */
"use strict";

const WIN = (() => {
  const E = NetEngine;
  const h = (s) => esc(s);
  const wins = [];
  let cur = {}; // kind -> {el, redraw}

  function win(kind, title, sub, body, o) {
    const opt = o || {};
    let w = cur[kind];
    const host = PKT.root().querySelector("#smWins");
    if (!w) {
      const el = document.createElement("div");
      el.className = "sm-win w-" + kind;
      el.setAttribute("role", "dialog");
      el.innerHTML = `<header><div><b></b><span></span></div><button type="button" class="x" aria-label="Close">×</button></header><div class="bd"></div>`;
      host.appendChild(el);
      w = cur[kind] = { el, kind };
      el.querySelector(".x").addEventListener("click", () => shut(kind));
      drag(el);
    }
    wins.splice(wins.indexOf(w) >>> 0, 1);
    wins.push(w);
    wins.forEach((x, i) => (x.el.style.zIndex = 5 + i));
    w.el.setAttribute("aria-label", title);
    w.el.querySelector("header b").textContent = title;
    w.el.querySelector("header span").textContent = sub || "";
    const bd = w.el.querySelector(".bd");
    bd.innerHTML = body;
    w.redraw = opt.redraw || null;
    if (opt.wire) opt.wire(bd);
    return bd;
  }
  function shut(kind) {
    const w = cur[kind];
    if (!w) return;
    w.el.remove();
    wins.splice(wins.indexOf(w), 1);
    delete cur[kind];
    if (kind === "dev") {
      PKT.ST.sel = null;
      PKT.root().querySelectorAll(".nd.on").forEach((x) => x.classList.remove("on"));
    }
  }
  function closeTop() {
    if (!wins.length) return false;
    shut(wins[wins.length - 1].kind);
    return true;
  }
  function refresh() {
    for (const w of wins.slice()) if (w.redraw) w.redraw();
  }
  function drag(el) {
    const hd = el.querySelector("header");
    hd.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const r = el.getBoundingClientRect(),
        dx = e.clientX - r.left,
        dy = e.clientY - r.top;
      hd.setPointerCapture(e.pointerId);
      const mv = (m) => {
        el.style.left = Math.max(0, Math.min(innerWidth - 120, m.clientX - dx)) + "px";
        el.style.top = Math.max(0, Math.min(innerHeight - 40, m.clientY - dy)) + "px";
        el.style.right = "auto";
        el.style.bottom = "auto";
      };
      hd.addEventListener("pointermove", mv);
      hd.addEventListener("pointerup", () => hd.removeEventListener("pointermove", mv), { once: true });
    });
  }
  const tabs = (list, on) => `<div class="sm-tabs" role="tablist">${list.map(([k, t]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === on}">${h(t)}</button>`).join("")}</div>`;
  const wireTabs = (bd, f) => bd.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => f(b.dataset.tab)));

  /* ------------------------------------------------------------------ PDU information */
  const LAY = { 7: "Application", 4: "Transport", 3: "Network", 2: "Data link", 1: "Physical" };
  const icmpName = (t) => ({ echo: "echo request", reply: "echo reply", "time-exceeded": "time exceeded", unreachable: "destination unreachable", "port-unreachable": "port unreachable" })[t] || t;
  const l4Line = (ip) =>
    ip.proto === "ICMP" ? `ICMP ${icmpName(ip.l4.type)}${["echo", "reply"].includes(ip.l4.type) ? ", sequence " + ip.l4.seq : ""}` : `${ip.proto} ${ip.l4.sport} → ${ip.l4.dport}${ip.l4.flags ? " " + ip.l4.flags : ""}`;
  function layersOf(fr) {
    if (!fr) return null;
    const o = { 1: "Bits on the cable" };
    o[2] = `${fr.tag != null ? "802.1Q VLAN " + fr.tag + ", " : ""}${fr.src} → ${fr.dst === E.BCAST ? "broadcast" : fr.dst}`;
    if (fr.et === "ARP") {
      o[2] += `. ARP ${fr.arp.op}: ${fr.arp.op === "request" ? "who has " + fr.arp.tip : fr.arp.sip + " is at " + fr.arp.smac}`;
      return o;
    }
    const ip = fr.ip;
    if (ip.esp) {
      o[3] = `IPsec ${ip.src} → ${ip.dst}, UDP 12346, carrying ${ip.inner.src} → ${ip.inner.dst} (VPN ${ip.esp.vpn})`;
      return o;
    }
    o[3] = `IP ${ip.src} → ${ip.dst}, TTL ${ip.ttl}` + (ip.proto === "ICMP" ? `, ${l4Line(ip)}` : "");
    if (ip.proto !== "ICMP") o[4] = l4Line(ip);
    if (ip.l4 && ip.l4.info) o[7] = ip.l4.info;
    return o;
  }
  /* the real header checksum, worked out over the fields shown */
  function ipSum(ip, total) {
    const n = (s) => E.ip2n(s);
    const pr = { ICMP: 1, TCP: 6, UDP: 17 }[ip.proto];
    const w = [0x4500 | (ip.tos || 0), total, ip.id & 0xffff, 0, (ip.ttl << 8) | pr, Math.floor(n(ip.src) / 65536), n(ip.src) % 65536, Math.floor(n(ip.dst) / 65536), n(ip.dst) % 65536];
    let s = w.reduce((a, x) => a + x, 0);
    while (s >> 16) s = (s & 0xffff) + (s >> 16);
    return "0x" + (~s & 0xffff).toString(16).padStart(4, "0");
  }
  const F = (bits, name, val) => `<div style="--w:${bits}"><i>${h(name)}</i><b>${h(val)}</b></div>`;
  const hdr = (t, cells) => `<h4>${h(t)}</h4><div class="hd">${cells.join("")}</div>`;
  function ipHdr(ip, name) {
    const pr = { ICMP: "1 (ICMP)", TCP: "6 (TCP)", UDP: "17 (UDP)" }[ip.proto],
      tot = ip.size;
    return hdr(name || "IPv4", [
      F(4, "Version", 4),
      F(4, "IHL", 5),
      F(8, "DSCP / ECN", "0x" + (ip.tos || 0).toString(16).padStart(2, "0")),
      F(16, "Total length", ip.esp ? "inner packet + IPsec overhead" : tot),
      F(16, "Identification", ip.id),
      F(3, "Flags", "0"),
      F(13, "Fragment offset", 0),
      F(8, "TTL", ip.ttl),
      F(8, "Protocol", pr),
      F(16, "Header checksum", ip.esp ? "—" : ipSum(ip, tot)),
      F(32, "Source address", ip.src),
      F(32, "Destination address", ip.dst),
    ]);
  }
  function l4Hdr(ip) {
    const l = ip.l4;
    if (ip.proto === "ICMP") {
      const [ty, co] = { echo: [8, 0], reply: [0, 0], "time-exceeded": [11, 0], unreachable: [3, 1], "port-unreachable": [3, 3] }[l.type] || ["?", 0];
      return hdr("ICMP", [F(8, "Type", `${ty} (${icmpName(l.type)})`), F(8, "Code", co), F(16, "Identifier", l.id), F(16, "Sequence", l.seq)]);
    }
    if (ip.proto === "TCP") return hdr("TCP", [F(16, "Source port", l.sport), F(16, "Destination port", l.dport), F(32, "Sequence", l.seq), F(32, "Acknowledgement", l.ack), F(16, "Flags", l.flags), F(16, "Window", 65535), ...(l.info ? [F(32, "Data", l.info)] : [])]);
    return hdr("UDP", [F(16, "Source port", l.sport), F(16, "Destination port", l.dport), ...(l.info ? [F(32, "Data", l.info)] : [])]);
  }
  function frameHtml(fr) {
    const o = [
      hdr("Ethernet II", [
        F(16, "Destination MAC", fr.dst),
        F(16, "Source MAC", fr.src),
        ...(fr.tag != null ? [F(16, "802.1Q", "VLAN " + fr.tag + ", priority 0")] : []),
        F(16, "EtherType", fr.et === "ARP" ? "0x0806 (ARP)" : "0x0800 (IPv4)"),
      ]),
    ];
    if (fr.et === "ARP") {
      const a = fr.arp;
      o.push(hdr("ARP", [F(16, "Hardware type", "1 (Ethernet)"), F(16, "Protocol type", "0x0800"), F(16, "Lengths", "6, 4"), F(16, "Operation", a.op === "request" ? "1 (request)" : "2 (reply)"), F(16, "Sender MAC", a.smac), F(16, "Sender IP", a.sip), F(16, "Target MAC", a.tmac), F(16, "Target IP", a.tip)]));
      return o.join("");
    }
    if (fr.ip.esp) {
      o.push(ipHdr(fr.ip, "Outer IPv4 (tunnel)"));
      o.push(hdr("UDP and ESP", [F(16, "Source port", 12346), F(16, "Destination port", 12346), F(16, "Label", "VPN " + fr.ip.esp.vpn), F(16, "Transport color", fr.ip.esp.color)]));
      o.push(`<p class="nt">From here on the packet is encrypted. It is shown because this is a simulation.</p>`);
      o.push(ipHdr(fr.ip.inner, "Inner IPv4"), l4Hdr(fr.ip.inner));
    } else o.push(ipHdr(fr.ip), l4Hdr(fr.ip));
    return o.join("");
  }
  let pduTab = "osi",
    pduLay = 3;
  function pdu(n) {
    const run = PKT.run(),
      e = run.events.find((x) => x.n === n);
    if (!e) return;
    PKT.ST.selEv = n;
    const f = run.flows.get(e.flow);
    const li = layersOf(e.fin),
      fo = e.outs.length ? e.outs[0].frame : null,
      lo = layersOf(fo);
    const lines = (side) => e[side].filter((x) => x[0] === pduLay);
    const stack = (l, side, none) =>
      `<div class="os"><h4>${side === "in" ? "In layers" : "Out layers"}</h4>${Object.keys(LAY)
        .reverse()
        .sort((a, b) => b - a)
        .map((k) => {
          const has = l && l[k],
            wk = e[side].some((x) => x[0] === +k);
          return `<button type="button" data-l="${k}" class="${has || wk ? "" : "no"}${pduLay === +k ? " on" : ""}"><i>Layer ${k}</i><span>${h(has ? l[k] : wk ? LAY[k] : "—")}</span></button>`;
        })
        .join("")}${l ? "" : `<p class="nt">${none}</p>`}</div>`;
    const head = `<p class="lead">${h(PKT.nodeName(f.src))} → ${h(f.dst)}, ${h(f.app === "PING" ? "ICMP echo" : f.app)}, at ${(e.t / 1000).toFixed(3)} s.${e.last ? ` Received from ${h(PKT.nodeName(e.last))}${e.inPort ? " on " + h(e.inPort) : ""}.` : ""}</p>${e.st === "drop" ? `<p class="bad">${h(e.why)}</p>` : ""}`;
    const evs = run.events.filter((x) => x.flow === e.flow && x.t <= PKT.ST.cursor),
      k = evs.indexOf(e);
    let body = "";
    if (pduTab === "osi") {
      const a = lines("in"),
        b = lines("out");
      body = `<div class="osi">${stack(li, "in", "The PDU is created here.")}${stack(lo, "out", e.st === "drop" ? "The PDU stops here." : e.st === "accept" ? "The PDU ends here." : "Nothing is sent.")}</div>
        <div class="steps"><h4>Layer ${pduLay}, ${LAY[pduLay].toLowerCase()}</h4>${a.length + b.length ? `<ol>${[...a, ...b].map((x) => `<li>${h(x[1])}</li>`).join("")}</ol>` : `<p class="nt">This device does nothing at this layer.</p>`}</div>`;
    } else {
      const fr = pduTab === "in" ? e.fin : fo;
      body = fr ? `<div class="pd-h">${frameHtml(fr)}</div>${pduTab === "out" && e.outs.length > 1 ? `<p class="nt">Copies go out of ${e.outs.length} ports: ${h(e.outs.map((o) => o.port).join(", "))}.</p>` : ""}` : `<p class="nt">${pduTab === "in" ? "The PDU is created on this device, so nothing was received." : "Nothing leaves this device."}</p>`;
    }
    win("pdu", `PDU at ${PKT.nodeName(e.at)}`, e.type, head + tabs([["osi", "OSI model"], ["in", "Inbound PDU"], ["out", "Outbound PDU"]], pduTab) + body + `<footer><button type="button" data-st="-1"${k <= 0 ? " disabled" : ""}>Previous device</button><button type="button" data-st="1"${k >= evs.length - 1 ? " disabled" : ""}>Next device</button></footer>`, {
      wire: (bd) => {
        wireTabs(bd, (t) => ((pduTab = t), pdu(n)));
        bd.querySelectorAll("[data-l]").forEach((b) => b.addEventListener("click", () => ((pduLay = +b.dataset.l), pdu(n))));
        bd.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => pdu(evs[k + +b.dataset.st].n)));
      },
    });
  }

  /* ------------------------------------------------------------------ devices */
  const row = (c) => `<tr>${c.map((x) => `<td>${x}</td>`).join("")}</tr>`;
  const table = (hd, rows, none) => (rows.length ? `<table class="sm-t"><thead><tr>${hd.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>` : `<p class="nt">${none}</p>`);
  let devTab = {};
  const terms = new Map(); // host -> lines
  function device(it, tab) {
    const net = PKT.net(),
      n = net.nodes.get(it.node);
    const o = it.ep || it.dev;
    if (!n) return;
    const host = n.kind === "host";
    const list = host
      ? [["ip", "IP configuration"], ["cmd", "Command prompt"], ["srv", "Services"]]
      : [["if", "Interfaces"], ["rt", "Routing"], ["arp", "ARP"], ...(n.sw ? [["mac", "MAC table"]] : []), ...(n.omp ? [["tun", "Tunnels"]] : []), ...(n.kind === "fw" ? [["pol", "Policy"]] : []), ["cmd", "Test"]];
    const kind = host ? "host" : n.kind;
    if (tab) devTab[kind] = tab;
    let t = devTab[kind];
    if (!list.some((x) => x[0] === t)) t = list[0][0];
    const dn = net.downNodes.has(it.key);
    let body = "";
    if (t === "ip") body = hostIp(n, it);
    else if (t === "srv") body = `<p class="nt">Every port on this host is taken to be open. List the ports that should refuse, to test how a client sees it.</p><div class="fm"><label>Closed ports<input id="wnClosed" value="${h([...(PKT.ST.closed.get(n.id) || [])].join(", "))}" placeholder="for example 80, 3389" /></label><button type="button" id="wnClosedGo" class="go">Apply</button></div>`;
    else if (t === "cmd") body = `<div class="cmd"><pre id="wnOut"></pre><form id="wnForm"><label for="wnIn">${host ? "C:\\&gt;" : h(it.label) + "#"}</label><input id="wnIn" autocomplete="off" spellcheck="false" placeholder="ping ${h(sample(n))}" /></form></div>`;
    else if (t === "if") body = ifaces(n);
    else if (t === "rt")
      body = [...n.rib.keys()]
        .sort()
        .map(
          (v) =>
            `<h4>${h(E.vrfName(n, v))}</h4>` +
            table(
              ["", "Prefix", "Next hop", "Out", "Metric"],
              (n.rib.get(v) || []).map((r) => row([`<b class="rc" title="${E.CODE[r.code]}">${r.code}</b>`, `${r.net}/${r.len}`, r.peers ? r.peers.map((p) => h(PKT.nodeName(p))).join("<br>") : r.hops.map((x) => x.via || "connected").join("<br>"), r.peers ? "tunnel" : r.hops.map((x) => h(x.iface)).join("<br>"), r.metric ?? ""])),
              "No routes: every interface in this table is down."
            )
        )
        .join("") + (n.tracks || []).map((x) => `<p class="nt">Track ${x.id}: ${x.target} is ${n.trackUp.get(x.id) ? "reachable, the tracked static routes are installed" : "not reachable, the tracked static routes are withdrawn"}.</p>`).join("");
    else if (t === "arp") body = table(["Address", "MAC", "Interface"], [...n.arp].map(([k, m]) => row([h(k.split("|")[1]), m, h(k.split("|")[0])])), "The ARP table is empty.");
    else if (t === "mac")
      body = table(
        ["VLAN", "MAC", "Port", "Belongs to"],
        [...n.mac]
          .map(([k, p]) => [+k.split("|")[0], k.split("|")[1], p])
          .sort((a, b) => a[0] - b[0])
          .map(([v, m, p]) => row([v, m, h(p), h(macOwner(m))])),
        "The MAC table is empty."
      );
    else if (t === "tun")
      body =
        `<p class="nt">Tunnels to every other edge. BFD is up when the underlay carries the tunnel both ways.</p>` +
        table(
          ["Edge", "In use", "mpls", "private1"],
          net.edges
            .filter((x) => x !== n && x.omp.site !== n.omp.site)
            .map((x) => {
              const u = net.tunnel(n, x),
                s = (i) => (net.bfd(n, n.omp.tlocs[i], x, x.omp.tlocs[i]) ? `<span class="ok">up</span>` : `<span class="no">down</span>`);
              return row([h(PKT.nodeName(x.id)), u ? u.src.color + (u.dst.color !== u.src.color ? " to " + u.dst.color : "") : `<span class="no">none</span>`, s(0), s(1)]);
            }),
          "No other edges."
        );
    else if (t === "pol") body = policy(n);
    const real = o.ip && window.__live;
    win(
      "dev",
      it.ep ? it.ep.name : n.members ? n.members.join(" + ") : n.id,
      `${it.ep ? it.ep.role || "Host" : KIND[it.dev.kind].label}, ${sites[it.site].title}${dn ? ", down" : n.ha && !net.active(n.id) ? ", HA standby" : ""}`,
      `<div class="acts"><button type="button" data-a="from">Test from here</button><button type="button" data-a="to">Test to here</button>${host ? "" : `<button type="button" data-a="cli">Open CLI</button>`}<button type="button" data-a="pow">${dn ? "Switch on" : "Switch off"}</button>${real ? `<button type="button" data-a="real" title="A real ping from the monitoring server, not a simulation">Real ping</button>` : ""}</div><p id="wnReal" class="nt" hidden></p>${tabs(list, t)}<div class="pane">${body}</div>`,
      {
        redraw: () => cur.dev && (document.activeElement && cur.dev.el.contains(document.activeElement) && document.activeElement.tagName === "INPUT" ? null : device(it)),
        wire: (bd) => {
          wireTabs(bd, (x) => ((devTab[kind] = x), device(it)));
          bd.querySelectorAll("[data-a]").forEach((b) =>
            b.addEventListener("click", () => {
              if (b.dataset.a === "from" || b.dataset.a === "to") {
                const ip = PKT.epIp(it.key);
                if (!ip) return PKT.say(`${it.label} has no address in the IP list.`);
                shut("dev");
                PROBE.use(b.dataset.a === "from" ? "a" : "b", ip);
              } else if (b.dataset.a === "cli") {
                if (SIMX.canCli(it.dev)) SIMX.open(it.dev);
                else PKT.say("This device has no console in the design data.");
              } else if (b.dataset.a === "pow") {
                const D = PKT.ST.down;
                D.has(it.key) ? D.delete(it.key) : D.add(it.key);
                PKT.changed(`${it.label} is ${D.has(it.key) ? "off" : "on"}.`);
                device(it);
              } else realPing(bd, o.ip, b);
            })
          );
          wireDev(bd, n, it, t);
        },
      }
    );
  }
  const macOwner = (m) => {
    for (const x of PKT.net().nodes.values()) for (const i of x.ifs.values()) if (i.mac === m) return PKT.nodeName(x.id) + (x.kind === "host" ? "" : " " + i.id);
    return "";
  };
  const sample = (n) => ((n.routes.find((r) => r.len === 0) || {}).via) || "10.1.1.20";
  async function realPing(bd, ip, b) {
    const p = bd.querySelector("#wnReal");
    p.hidden = false;
    p.textContent = `Pinging ${ip} from the server…`;
    b.disabled = true;
    try {
      const r = await fetch("/api/tools/ping", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ip }) });
      const j = await r.json();
      p.textContent = !r.ok ? j.detail || "The server refused the ping." : `${j.demo ? "Demo data: " : ""}${ip} ${j.alive ? `answered ${j.received} of ${j.sent}, ${j.avg_ms} ms on average` : `did not answer (${j.sent} sent)`}.`;
    } catch (e) {
      p.textContent = "The server could not be reached.";
    }
    b.disabled = false;
  }
  function hostIp(n, it) {
    const i = [...n.ifs.values()][0],
      gw = (n.routes.find((r) => r.len === 0) || {}).via || "";
    return `<div class="fm"><label>IP address<input id="wnIp" value="${h(i ? i.ip || "" : "")}" /></label><label>Prefix length<input id="wnLen" value="${i ? i.len : 24}" inputmode="numeric" /></label><label>Default gateway<input id="wnGw" value="${h(gw)}" /></label><button type="button" id="wnIpGo" class="go"${i ? "" : " disabled"}>Apply</button></div>
      <p class="nt">${n.gwAssumed ? "The IP list has no gateway for this host, so the gateway of its VLAN is used. " : ""}A change here is only for this test.</p>
      ${table(["Card", "VLAN", "Address", "MAC"], [...n.ifs.values()].map((x) => row([h(x.id), h(x.vlan ?? "—"), x.ip ? `${x.ip}/${x.len}` : "—", x.mac])), "This host has no address in the IP list.")}
      ${n.alias.length ? `<h4>Virtual machines on this server</h4>${table(["Name", "Address"], n.alias.map((a) => row([h(a.name), a.ip])), "")}` : ""}`;
  }
  function ifaces(n) {
    const net = PKT.net();
    const r3 = [...n.ifs.values()].filter((i) => i.ip).map((i) => row([h(i.id), i.ip + "/" + i.len, h(E.vrfName(n, i.vrf)), net.ifUp(n, i) ? `<span class="ok">up</span>` : `<span class="no">down</span>`, h({ "/31": "worked out from the /31", LLD: "from the LLD", "IP list": "gateway in the IP list" }[i.src] || "")]));
    const r2 = [...n.ports.values()].map((p) => {
      const c = net.cableOn(n.id, p.id),
        s = n.sw && n.sw[p.id],
        f = c && (c.a[0] === n.id && c.a[1] === p.id ? c.b : c.a);
      return [p.id, c, row([h(p.id), c ? `<span class="ok">up</span>` : p.shut ? `<span class="no">shut</span>` : "not connected", s ? (s.mode === "trunk" ? "trunk " + (s.allowed === "all" ? "all" : [...s.allowed].sort((a, b) => a - b).join(",")) : s.mode === "access" ? "access " + s.vlan : "routed") : "", c ? h(PKT.nodeName(f[0]) + " " + f[1]) : ""])];
    });
    return `<h4>Addresses</h4>${table(["Interface", "Address", "Table", "State", ""], r3, "No addresses.")}<h4>Ports</h4>${table(["Port", "State", n.sw ? "Mode" : "", "Connected to"], r2.filter((x) => x[1]).concat(r2.filter((x) => !x[1])).map((x) => x[2]), "No ports.")}`;
  }
  function policy(n) {
    const P = SIMRULES.get(n.site) || { def: "permit", rules: [] };
    return `<p class="nt">The FortiGate policy table is not part of the design files, so traffic is permitted by assumption until you add rules. Rules are read from the top.</p>
      ${table(["#", "From", "To", "Service", "Action", ""], P.rules.map((r) => row([r.id, h(r.src), h(r.dst), h(r.svc), r.action === "deny" ? `<span class="no">deny</span>` : `<span class="ok">permit</span>`, `<button type="button" data-rd="${r.id}">Remove</button>`])), "No rules yet.")}
      <div class="fm"><label>From<input id="rlS" placeholder="any, VLAN, IP or subnet" /></label><label>To<input id="rlD" placeholder="any, VLAN, IP or subnet" /></label><label>Service<select id="rlV">${["any", ...Object.keys(E.APPS).filter((a) => !["TCP", "UDP"].includes(a))].map((a) => `<option>${a}</option>`).join("")}</select></label><label>Action<select id="rlA"><option value="permit">permit</option><option value="deny">deny</option></select></label><button type="button" id="rlGo" class="go">Add rule</button></div>
      <div class="fm"><label>When no rule matches<select id="rlDef"><option value="permit"${P.def === "permit" ? " selected" : ""}>permit (assumed)</option><option value="deny"${P.def === "deny" ? " selected" : ""}>deny, as a FortiGate does</option></select></label></div>`;
  }
  function wireDev(bd, n, it, t) {
    const $b = (s) => bd.querySelector(s);
    if (t === "ip" && $b("#wnIpGo"))
      $b("#wnIpGo").addEventListener("click", () => {
        const ip = $b("#wnIp").value.trim(),
          len = +$b("#wnLen").value,
          gw = $b("#wnGw").value.trim();
        if ((ip && !E.ipOk(ip)) || !(len >= 1 && len <= 32) || (gw && !E.ipOk(gw))) return PKT.say("Check the address, the prefix length and the gateway: one of them is not valid.");
        PKT.ST.hostCfg.set(n.id, { ip, len, gw });
        PKT.rebuild(true);
        PKT.changed(`${it.label} now uses ${ip || "no address"}.`);
        device(it);
      });
    if (t === "srv")
      $b("#wnClosedGo").addEventListener("click", () => {
        const l = $b("#wnClosed").value.split(/[\s,]+/).filter((x) => /^\d+$/.test(x));
        l.length ? PKT.ST.closed.set(n.id, new Set(l)) : PKT.ST.closed.delete(n.id);
        PKT.rebuild(true);
        PKT.changed(l.length ? `${it.label} refuses ${l.join(", ")}.` : `${it.label} answers on every port.`);
      });
    if (t === "pol") {
      const P = SIMRULES.get(n.site) || { def: "permit", rules: [] };
      const put = (m) => {
        SIMRULES.set(n.site, P);
        PKT.rebuild(true);
        PKT.changed(m);
        device(it);
      };
      $b("#rlGo").addEventListener("click", () => {
        const ok = (v) => !v || v === "any" || /^\d{1,4}$/.test(v) || E.ipOk(v) || (/^[\d.]+\/\d{1,2}$/.test(v) && E.ipOk(v.split("/")[0]));
        const src = $b("#rlS").value.trim() || "any",
          dst = $b("#rlD").value.trim() || "any";
        if (!ok(src) || !ok(dst)) return PKT.say("A rule end is any, a VLAN number, an address or a subnet such as 10.1.1.0/24.");
        P.rules.push({ id: Math.max(0, ...P.rules.map((r) => r.id)) + 1, src, dst, svc: $b("#rlV").value, action: $b("#rlA").value });
        put("Firewall rule added. Fire the PDU again to see it applied.");
      });
      $b("#rlDef").addEventListener("change", (e) => ((P.def = e.target.value), put(P.def === "deny" ? "Traffic without a matching rule is now denied." : "Traffic without a matching rule is permitted.")));
      bd.querySelectorAll("[data-rd]").forEach((b) => b.addEventListener("click", () => ((P.rules = P.rules.filter((r) => r.id !== +b.dataset.rd)), put("Firewall rule removed."))));
    }
    if (t === "cmd") {
      const out = $b("#wnOut"),
        inp = $b("#wnIn"),
        host = n.kind === "host";
      const log = terms.get(n.id) || [host ? "Type ping, tracert, tnc <ip> <port>, ipconfig, arp -a or help." : "Type ping <ip>, traceroute <ip> or tnc <ip> <port>."];
      terms.set(n.id, log);
      const paint = () => {
        out.textContent = log.join("\n");
        out.scrollTop = out.scrollHeight;
      };
      paint();
      $b("#wnForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const l = inp.value.trim();
        inp.value = "";
        if (!l) return;
        log.push("", (host ? "C:\\>" : it.label + "#") + l, ...command(n, l));
        if (log.length > 400) log.splice(0, 100);
        paint();
      });
    }
  }
  /* name or address, the way somebody types it */
  function resolve(s) {
    if (E.ipOk(s)) return s;
    const x = PKT.find(s, 60).find((y) => y.name.toLowerCase() === s.toLowerCase());
    return x ? x.ip : null;
  }
  function command(n, line) {
    const net = PKT.net(),
      [c, ...a] = line.split(/\s+/),
      cmd = c.toLowerCase(),
      host = n.kind === "host";
    const need = (i) => {
      const ip = resolve(a[i] || "");
      return ip || null;
    };
    if (cmd === "help" || cmd === "?") return ["ping <ip or name>", "tracert <ip or name>", "tnc <ip> <port>     tests a TCP port", ...(host ? ["ipconfig /all", "arp -a"] : [])];
    if (cmd === "ipconfig" && host) {
      const gw = (n.routes.find((r) => r.len === 0) || {}).via;
      return [...n.ifs.values()].flatMap((i) => [`Ethernet adapter ${i.id}:`, `   Physical address. . : ${i.mac}`, `   IPv4 address. . . . : ${i.ip || "none"}`, `   Subnet mask . . . . : ${E.maskOf(i.len)}`, `   Default gateway . . : ${gw || "none"}`]);
    }
    if (cmd === "arp" && host) return n.arp.size ? ["  Internet address      Physical address", ...[...n.arp].map(([k, m]) => "  " + k.split("|")[1].padEnd(22) + m)] : ["No ARP entries found."];
    if (cmd === "ping") {
      const ip = need(0);
      if (!ip) return [`Ping request could not find host ${a[0] || ""}.`];
      const r = E.ping(net, n.id, ip, { vrf: PKT.vrfFor(n.id, ip) });
      const ok = r.filter((x) => x.ok).length;
      return [
        `Pinging ${ip} with 100 bytes of data:`,
        ...r.map((x) => (x.ok ? `Reply from ${ip}: bytes=100, ${x.ms} steps there and back, TTL=${x.ttl}` : x.from && x.type !== "reply" ? `Reply from ${x.from}: ${x.type === "time-exceeded" ? "TTL expired in transit" : "destination host unreachable"}.` : "Request timed out.")),
        `    Sent = ${r.length}, received = ${ok}, lost = ${r.length - ok} (${Math.round(((r.length - ok) / r.length) * 100)}% loss)`,
        ...(ok < r.length ? ["    Why: " + r.find((x) => !x.ok).why] : []),
      ];
    }
    if (["tracert", "traceroute"].includes(cmd)) {
      const ip = need(0);
      if (!ip) return [`Unable to resolve ${a[0] || ""}.`];
      const r = E.traceroute(net, n.id, ip, { vrf: PKT.vrfFor(n.id, ip) });
      return [`Tracing route to ${ip}`, ...r.hops.map((x) => `  ${String(x.ttl).padStart(2)}   ${x.ip ? x.ip.padEnd(16) + " " + ownerName(x.ip) : "*  no answer"}`), r.ok ? "Trace complete." : "Stopped: " + (r.why || "no answer")];
    }
    if (["tnc", "telnet", "ssh", "http"].includes(cmd)) {
      const ip = need(0),
        port = +(a[1] || { telnet: 23, ssh: 22, http: 80 }[cmd] || 0);
      if (!ip || !port) return ["Usage: tnc <ip> <port>"];
      const run = new E.Run(net, { record: false });
      const f = run.send({ src: n.id, dst: ip, app: "TCP", dport: port, vrf: PKT.vrfFor(n.id, ip) });
      run.drain();
      return [`TCP connect to ${ip} port ${port}: ${f.status === "ok" ? "open" : "failed. " + f.why}`];
    }
    return [`'${c}' is not a command here. Type help.`];
  }
  const ownerName = (ip) => {
    for (const x of PKT.net().nodes.values()) for (const i of x.ifs.values()) if (i.ip === ip) return PKT.nodeName(x.id) + (x.kind === "host" ? "" : " " + i.id);
    return "";
  };

  /* ------------------------------------------------------------------ cables */
  function cable(c) {
    const net = PKT.net(),
      pl = net.plugged(c),
      cut = PKT.ST.cut.has(c.id);
    const end = (e, d) => {
      const n = net.nodes.get(e[0]),
        s = n.sw && n.sw[e[1]];
      return row([h(d.split("/").pop()), h(e[1]), s ? (s.mode === "trunk" ? "trunk " + (s.allowed === "all" ? "all" : [...s.allowed].sort((a, b) => a - b).join(",")) : s.mode === "access" ? "access " + s.vlan : "routed") : h([...n.ifs.values()].filter((i) => net.logical(n, e[1]) === i.port).map((i) => (i.tag != null ? "VLAN " + i.tag : i.ip || "")).filter(Boolean).slice(0, 8).join(", ")), { up: `<span class="ok">up</span>`, down: `<span class="no">down</span>`, blocked: "blocked by STP", off: "not connected" }[net.light(c, e)]]);
    };
    win(
      "dev",
      c.role || "Cable",
      [c.label, c.media === "fiber" ? "fiber" : "copper", c.backup ? "backup position" : ""].filter(Boolean).join(", "),
      `<div class="acts">${c.backup ? `<button type="button" data-a="patch">${pl ? "Move the cable back" : "Move the cable to this port"}</button>` : ""}${pl ? `<button type="button" data-a="cut">${cut ? "Restore cable" : "Cut cable"}</button>` : ""}</div>
      ${table(["Device", "Port", "Carries", "Light"], [end(c.a, c.da), end(c.b, c.db)], "")}${c.note ? `<p class="nt">${h(c.note)}</p>` : ""}${c.backup && !pl ? `<p class="nt">Moving it here unplugs the normal position. The real port needs the same VLAN and address configuration as the one it replaces.</p>` : ""}`,
      {
        redraw: () => cable(PKT.net().cables.get(c.id) || c),
        wire: (bd) =>
          bd.querySelectorAll("[data-a]").forEach((b) =>
            b.addEventListener("click", () => {
              if (b.dataset.a === "patch") return PKT.patch(c, !pl);
              cut ? PKT.ST.cut.delete(c.id) : PKT.ST.cut.add(c.id);
              PKT.changed(cut ? "The cable is back." : "The cable is cut.");
            })
          ),
      }
    );
  }

  /* ------------------------------------------------------------------ complex PDU */
  function complex(p) {
    const ed = !!p.id,
      c = { app: "PING", dst: "", ttl: 255, tos: 0, size: 100, every: 0, sport: "", dport: "", color: PKT.PALETTE[PKT.ST.pdus.length % PKT.PALETTE.length], ...p };
    win(
      "cpdu",
      ed ? "Edit PDU" : "Create complex PDU",
      "from " + PKT.nodeName(c.src),
      `<div class="fm col">
        <label>Destination<input id="cpD" value="${h(c.dst)}" list="cpL" placeholder="IP address, or a name" /><datalist id="cpL"></datalist></label>
        <label>Application<select id="cpA">${Object.keys(E.APPS).map((a) => `<option${a === c.app ? " selected" : ""}>${a}</option>`).join("")}</select></label>
        <label>Source port<input id="cpS" value="${h(c.sport || "")}" placeholder="automatic" inputmode="numeric" /></label>
        <label>Destination port<input id="cpP" value="${h(c.dport || E.APPS[c.app].port || "")}" inputmode="numeric" /></label>
        <label>TTL<input id="cpT" value="${c.ttl}" inputmode="numeric" /></label>
        <label>DSCP / TOS<input id="cpO" value="${c.tos}" inputmode="numeric" /></label>
        <label>Size (bytes)<input id="cpZ" value="${c.size}" inputmode="numeric" /></label>
        <label>Repeat every (ms), 0 for one shot<input id="cpE" value="${c.every}" inputmode="numeric" /></label>
        <label>Color<input id="cpC" type="color" value="${c.color}" /></label>
      </div><p id="cpErr" class="bad" hidden></p><footer><button type="button" class="go" id="cpGo">${ed ? "Save and fire" : "Create PDU"}</button></footer>`,
      {
        wire: (bd) => {
          const v = (id) => bd.querySelector(id).value.trim();
          bd.querySelector("#cpD").addEventListener("input", () => {
            bd.querySelector("#cpL").innerHTML = PKT.find(v("#cpD"), 12).map((x) => `<option value="${h(x.ip)}">${h(x.name)}</option>`).join("");
          });
          bd.querySelector("#cpA").addEventListener("change", () => {
            bd.querySelector("#cpP").value = E.APPS[v("#cpA")].port || "";
          });
          bd.querySelector("#cpGo").addEventListener("click", () => {
            const err = bd.querySelector("#cpErr"),
              fail = (m) => ((err.hidden = false), (err.textContent = m));
            const dst = resolve(v("#cpD")),
              app = v("#cpA"),
              A = E.APPS[app],
              num = (x, d) => (x === "" ? d : +x);
            const o = { app, ttl: num(v("#cpT"), 255), tos: num(v("#cpO"), 0), size: num(v("#cpZ"), 100), every: num(v("#cpE"), 0), sport: num(v("#cpS"), 0), dport: num(v("#cpP"), 0), color: v("#cpC") };
            if (!dst) return fail("Type the destination as an IPv4 address, or a name exactly as in the IP list.");
            if (!(o.ttl >= 1 && o.ttl <= 255)) return fail("TTL is a number from 1 to 255.");
            if (!(o.tos >= 0 && o.tos <= 255)) return fail("DSCP / TOS is a number from 0 to 255.");
            if (!(o.size >= 28 && o.size <= 1500)) return fail("Size is from 28 to 1500 bytes.");
            if (A.proto !== "ICMP" && !(o.dport >= 1 && o.dport <= 65535)) return fail("Give a destination port from 1 to 65535.");
            if (!(o.every >= 0)) return fail("The repeat time is in milliseconds, or 0.");
            if (A.proto === "ICMP") o.dport = o.sport = 0;
            const hit = PKT.find(dst, 40).find((x) => x.ip === dst);
            Object.assign(o, { dst, dstName: hit ? hit.name : dst, vrf: PKT.vrfFor(c.src, dst) });
            shut("cpdu");
            if (ed) {
              Object.assign(p, o);
              PKT.fire(p);
            } else PKT.addPdu({ src: c.src, ...o });
            PKT.setTool("select");
          });
        },
      }
    );
  }

  /* ------------------------------------------------------------------ connectivity check */
  let ckTab = "sites",
    ckSrc = null,
    ckApp = "PING";
  function check() {
    const live = PKT.net();
    /* measured on filled tables, so a cold start does not read as a fault */
    const was = live.warm;
    if (!was) {
      live.warm = true;
      live.converge();
    }
    const hosts = [...live.nodes.values()].filter((n) => n.role === "host" && n.ep && [...n.ifs.values()].some((i) => i.ip));
    const ipOf = (n) => [...n.ifs.values()].find((i) => i.ip).ip;
    const gwOf = (n) => (n.routes.find((r) => r.len === 0) || {}).via;
    let body = "";
    if (ckTab === "sites") {
      const keys = [...new Set(hosts.map((n) => n.site))].sort((a, b) => sites[a].title.localeCompare(sites[b].title));
      const rep = {};
      for (const k of keys) rep[k] = hosts.find((n) => n.site === k && gwOf(n) && E.check(live, n.id, gwOf(n)).ok) || null;
      const ok = keys.filter((k) => rep[k]);
      let bad = 0;
      const cells = ok.map(
        (a) =>
          `<tr><th>${h(sites[a].title)}</th>${ok
            .map((b) => {
              if (a === b) return `<td class="same"></td>`;
              const r = E.check(live, rep[a].id, ipOf(rep[b]));
              if (!r.ok) bad++;
              return `<td><button type="button" class="${r.ok ? "ok" : "no"}" data-s="${h(rep[a].id)}" data-d="${ipOf(rep[b])}" title="${h(`${rep[a].ep.name} to ${rep[b].ep.name}: ${r.ok ? "works" : r.why}`)}" aria-label="${h(sites[a].title + " to " + sites[b].title + (r.ok ? " works" : " fails"))}">${r.ok ? "" : "×"}</button></td>`;
            })
            .join("")}</tr>`
      );
      body = `<p class="lead">One host of each site pings one host of every other site. ${bad ? `<b>${bad} of ${ok.length * (ok.length - 1)} directions fail.</b> Click a cell to fire that ping and see where it stops.` : "Every direction works."}</p><div class="mx"><table><thead><tr><th></th>${ok.map((k) => `<th><span>${h(sites[k].title)}</span></th>`).join("")}</tr></thead><tbody>${cells.join("")}</tbody></table></div>`;
    } else if (ckTab === "gw") {
      const l = hosts.map((n) => ({ n, gw: gwOf(n), r: gwOf(n) ? E.check(live, n.id, gwOf(n)) : { ok: false, why: "No gateway in the IP list, and none known for its VLAN." } })).filter((x) => !x.r.ok);
      body = `<p class="lead">Every host pings its default gateway. ${l.length ? `<b>${l.length} of ${hosts.length} cannot reach it.</b>` : `All ${hosts.length} reach it.`}</p>` + table(["Host", "Address", "Gateway", "Site", "Reason", ""], l.map((x) => row([h(x.n.ep.name), ipOf(x.n), h(x.gw || "—"), h(sites[x.n.site].title), h(x.r.why), x.gw ? `<button type="button" data-s="${h(x.n.id)}" data-d="${x.gw}">Show</button>` : ""])), "");
    } else {
      const src = ckSrc && live.nodes.get(ckSrc) ? ckSrc : hosts[0].id;
      const l = hosts.filter((n) => n.id !== src).map((n) => ({ n, r: E.check(live, src, ipOf(n), ckApp, PKT.vrfFor(src, ipOf(n))) }));
      const bad = l.filter((x) => !x.r.ok);
      body = `<div class="fm"><label>From<input id="ckS" list="ckL" value="${h(PKT.nodeName(src))}" /><datalist id="ckL"></datalist></label><label>Test<select id="ckA">${["PING", "HTTPS", "SSH", "RDP", "SNMP"].map((a) => `<option${a === ckApp ? " selected" : ""}>${a}</option>`).join("")}</select></label></div>
        <p class="lead">${bad.length ? `<b>${bad.length} of ${l.length} hosts cannot be reached.</b>` : `All ${l.length} hosts can be reached.`}</p>${table(["Host", "Address", "Site", "Reason", ""], bad.map((x) => row([h(x.n.ep.name), ipOf(x.n), h(sites[x.n.site].title), h(x.r.why), `<button type="button" data-s="${h(src)}" data-d="${ipOf(x.n)}">Show</button>`])), "")}`;
    }
    if (!was) {
      live.warm = false;
      live.converge();
    }
    const nt = PKT.notes();
    win("check", "Check connectivity", "on the simulated network, in its state now", tabs([["sites", "Site to site"], ["gw", "Hosts to gateway"], ["one", "One source to all"]], ckTab) + `<div class="pane">${body}</div>${nt.length ? `<details><summary>What the design files leave open (${nt.length})</summary><ul>${nt.map((x) => `<li>${h(x)}</li>`).join("")}</ul></details>` : ""}`, {
      redraw: check,
      wire: (bd) => {
        wireTabs(bd, (t) => ((ckTab = t), check()));
        bd.querySelectorAll("[data-s]").forEach((b) =>
          b.addEventListener("click", () => {
            const x = PKT.find(b.dataset.d, 40).find((y) => y.ip === b.dataset.d);
            shut("check");
            PKT.setRunMode("sim");
            PKT.addPdu({ src: b.dataset.s, dst: b.dataset.d, dstName: x ? x.name : b.dataset.d, app: ckTab === "one" ? ckApp : "PING", vrf: PKT.vrfFor(b.dataset.s, b.dataset.d) });
            PKT.play();
          })
        );
        const s = bd.querySelector("#ckS");
        if (s) {
          s.addEventListener("input", () => (bd.querySelector("#ckL").innerHTML = PKT.find(s.value, 12).map((x) => `<option>${h(x.name)}</option>`).join("")));
          s.addEventListener("change", () => {
            const x = PKT.find(s.value, 40).find((y) => y.name.toLowerCase() === s.value.trim().toLowerCase() || y.ip === s.value.trim());
            if (x) ((ckSrc = x.node), check());
          });
          bd.querySelector("#ckA").addEventListener("change", (e) => ((ckApp = e.target.value), check()));
        }
      },
    });
  }

  return { pdu, device, cable, complex, check, refresh, closeTop, shut };
})();
