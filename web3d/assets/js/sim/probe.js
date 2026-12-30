/* The panel on the left of the simulator: a source address, a destination address, and what becomes
   of a packet between them. The verdict, the numbered way, the reason of a loss and the
   configuration behind it are all read off the events of one run of engine.js; nothing here
   decides where a packet goes. */
"use strict";

const PROBE = (() => {
  const E = NetEngine;
  const h = (s) => esc(s);
  const APP_NAME = { PING: "Ping", HTTP: "Web, HTTP", HTTPS: "Web, HTTPS", SSH: "SSH", TELNET: "Telnet", RDP: "Remote desktop", SMB: "File share", FTP: "FTP", DNS: "DNS", NTP: "Time, NTP", SNMP: "SNMP", SYSLOG: "Syslog", TCP: "TCP port", UDP: "UDP port" };
  const S = { a: null, b: null, app: "PING", port: "", ask: null, res: null, leg: 0, open: null };
  let box = null;
  const $b = (s) => box.querySelector(s);
  const name = (id) => PKT.nodeName(id);
  const net = () => PKT.net();
  const siteOf = (n) => (n && sites[n.site] ? sites[n.site].title.replace(/ \(.*\)/, "") : "");
  const why = () => (S.res && S.res.why) || null;
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

  /* ------------------------------------------------------------------ whose address is it */
  function owner(ip) {
    let spare = null;
    for (const n of net().nodes.values()) {
      const i = [...n.ifs.values()].find((x) => x.ip === ip);
      const al = !i && (n.alias || []).find((x) => x.ip === ip);
      if (!i && !al) continue;
      const via = i || (net().aliasIf && net().aliasIf(n, al)) || [...n.ifs.values()].find((x) => x.ip);
      const o = { n, i: via, ip, name: al && n.kind === "host" ? al.name : name(n.id), on: al && n.kind === "host" ? name(n.id) : "", sub: i && n.kind !== "host" ? i.id : "" };
      if (net().active(n.id)) return o;
      spare = spare || o;
    }
    return spare;
  }
  /* every device that is up with this address: more than one, and the packet may go to either */
  const holders = (ip) => [...net().nodes.values()].filter((n) => net().active(n.id) && ([...n.ifs.values()].some((i) => i.ip === ip) || (n.kind === "host" && (n.alias || []).some((x) => x.ip === ip))));
  /* the devices that stand at the edge of a subnet */
  const gates = (ip) => {
    const out = [];
    for (const n of net().nodes.values()) if (n.kind !== "host") for (const i of n.ifs.values()) if (i.ip && i.len < 32 && E.inNet(ip, i.ip, i.len)) out.push({ n, i });
    return out;
  };
  const isDown = (id) => {
    const n = net().nodes.get(id);
    return !!n && !net().nodeUp(id);
  };
  const seenDown = (id) => PKT.ST.live && [...PKT.ST.liveDown].some((k) => k === id || (net().nodes.get(id) || { members: [] }).members?.includes(k));
  const downWord = (id, many) => (seenDown(id) ? `NetTwin sees ${many ? "them" : "it"} down on the real network now` : `${many ? "they were" : "it was"} switched off here`);

  /* what was typed: an address, or the name of something that has one */
  function read(text) {
    const t = text.trim();
    if (!t) return { err: "Type an address or a name." };
    if (/^[\d.]+$/.test(t)) return E.ipOk(t) ? { ip: t, own: owner(t) } : { err: `${t} is not an IPv4 address.` };
    const l = PKT.find(t, 40).filter((x) => x.ip),
      x = l.find((y) => y.name.toLowerCase() === t.toLowerCase()) || (l.length === 1 ? l[0] : null);
    if (x) return { ip: x.ip, own: owner(x.ip) };
    return { err: l.length ? `${l.length} things match “${t}”. Pick one from the list.` : `Nothing here is called ${t}.` };
  }

  /* ------------------------------------------------------------------ the form */
  function html() {
    const field = (k, t) =>
      `<div class="pb-f"><label for="pb${k}">${t}</label><div class="pb-in"><input id="pb${k}" autocomplete="off" spellcheck="false" placeholder="IP or name" aria-describedby="pbw${k}" /><button type="button" data-ask="${k}" title="Pick it on the drawing" aria-label="Pick the ${t.toLowerCase()} on the drawing"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="5.5"/><path d="M10 1.5v5M10 13.5v5M1.5 10h5M13.5 10h5"/></svg></button><div class="pb-l" id="pbl${k}" hidden></div></div><p class="pb-w" id="pbw${k}"></p></div>`;
    return `<form id="pbForm" novalidate><h2>Test a connection</h2>
      ${field("a", "Source")}
      <button type="button" id="pbSwap" title="Swap the two, to test the other way" aria-label="Swap source and destination"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 3v13M3.5 13l3 3 3-3M13.5 17V4M10.5 7l3-3 3 3"/></svg></button>
      ${field("b", "Destination")}
      <div class="pb-r"><select id="pbApp" aria-label="Test with">${Object.keys(APP_NAME)
        .map((k) => `<option value="${k}">${APP_NAME[k]}${E.APPS[k].port ? " (" + E.APPS[k].port + ")" : ""}</option>`)
        .join("")}</select><input id="pbPort" inputmode="numeric" placeholder="Port" aria-label="Destination port" hidden /><button type="submit" class="go">Check</button></div>
      <p class="pb-e" id="pbErr" role="alert" hidden></p></form>
      <button type="button" id="pbAll" class="lk">Check every site to every other site</button>
      <div id="pbRes" aria-live="polite"></div>`;
  }
  function mount(el) {
    box = el;
    box.innerHTML = html();
    $b("#pbForm").addEventListener("submit", (e) => (e.preventDefault(), check()));
    $b("#pbAll").addEventListener("click", () => WIN.check());
    $b("#pbSwap").addEventListener("click", () => {
      const [a, b] = [$b("#pba").value, $b("#pbb").value];
      $b("#pba").value = b;
      $b("#pbb").value = a;
      who("a");
      who("b");
      if (S.res) check();
    });
    $b("#pbApp").addEventListener("change", () => ($b("#pbPort").hidden = !["TCP", "UDP"].includes($b("#pbApp").value)));
    for (const k of ["a", "b"]) {
      const q = $b("#pb" + k),
        l = $b("#pbl" + k);
      q.addEventListener("input", () => {
        const f = PKT.find(q.value, 8).filter((x) => x.ip);
        l.innerHTML = f.map((x, i) => `<button type="button" data-ip="${h(x.ip)}" data-nm="${h(x.name)}"${i ? "" : ' class="on"'}><b>${h(x.name)}</b><code>${h(x.ip)}</code><span>${h(x.sub)}</span></button>`).join("");
        l.hidden = !f.length || (f.length === 1 && f[0].ip === q.value.trim());
        who(k);
      });
      q.addEventListener("keydown", (e) => {
        e.stopPropagation(); // the drawing has keys of its own
        const bs = [...l.children],
          i = bs.findIndex((b) => b.classList.contains("on"));
        if (e.key === "Escape") l.hidden = true;
        else if (l.hidden) return;
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          bs[i]?.classList.remove("on");
          const n = bs[(i + (e.key === "ArrowDown" ? 1 : bs.length - 1)) % bs.length];
          n.classList.add("on");
          n.scrollIntoView({ block: "nearest" });
        } else if (e.key === "Enter" && !E.ipOk(q.value.trim())) {
          e.preventDefault();
          choose(k, bs[i] || bs[0]);
        }
      });
      q.addEventListener("blur", () => setTimeout(() => (l.hidden = true), 150));
      l.addEventListener("pointerdown", (e) => {
        const b = e.target.closest("[data-ip]");
        if (b) (e.preventDefault(), choose(k, b));
      });
      box.querySelector(`[data-ask="${k}"]`).addEventListener("click", () => ask(S.ask === k ? null : k));
    }
    $b("#pbRes").addEventListener("click", act);
  }
  function choose(k, b) {
    $b("#pb" + k).value = b.dataset.ip;
    $b("#pbl" + k).hidden = true;
    who(k);
    const next = k === "a" ? "#pbb" : null;
    if (next && !$b(next).value) $b(next).focus();
  }
  /* under each field: what has that address */
  function who(k) {
    const t = $b("#pb" + k).value.trim(),
      w = $b("#pbw" + k);
    if (!E.ipOk(t)) return void (w.textContent = "");
    const o = owner(t),
      two = holders(t);
    if (two.length > 1) return void (w.textContent = `${two.length} devices have this address: ${two.map((n) => name(n.id)).join(", ")}.`);
    w.textContent = o ? `${o.name}${o.sub ? " " + o.sub : ""}${o.on ? ", on " + o.on : ""}, ${siteOf(o.n)}` : nearText(t);
  }
  function nearText(ip) {
    const g = gates(ip)[0];
    return g ? `Nothing in the design has it. It falls in the network of ${name(g.n.id)} ${g.i.id}, ${siteOf(g.n)}.` : "Nothing in the design has it, and no device has its network.";
  }
  /* the next click on the drawing fills this field */
  function ask(k) {
    S.ask = null;
    PKT.setTool("select"); // asks this panel to stop waiting, so before it starts to
    S.ask = k;
    box.querySelectorAll("[data-ask]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.ask === k));
    PKT.asking(!!k);
    if (k) PKT.say(`Click the ${k === "a" ? "source" : "destination"} on the drawing.`);
  }
  function take(it) {
    if (!S.ask) return false;
    const k = S.ask,
      ip = PKT.epIp(it.key);
    if (!ip) return PKT.say(`${it.label} has no address in the IP list. Click another one.`), true;
    set(k, ip);
    ask(null);
    if (k === "a" && !$b("#pbb").value) ask("b");
    else if ($b("#pba").value && $b("#pbb").value) check();
    return true;
  }
  function set(k, ip) {
    $b("#pb" + k).value = ip;
    who(k);
  }
  function fail(k, m) {
    const e = $b("#pbErr");
    if (m && S.res) clear(); // an old answer under a new question would be read as its answer
    e.hidden = !m;
    e.innerHTML = m || "";
    if (k) $b("#pb" + k).focus();
  }

  /* ------------------------------------------------------------------ one check */
  function check() {
    fail();
    const a = read($b("#pba").value),
      b = read($b("#pbb").value);
    if (a.err) return fail("a", "Source: " + h(a.err));
    if (b.err) return fail("b", "Destination: " + h(b.err));
    if (!a.own) {
      const g = gates(a.ip)[0],
        x = g && [...net().nodes.values()].find((n) => n.kind === "host" && [...n.ifs.values()].some((i) => i.ip && E.inNet(i.ip, g.i.ip, g.i.len)));
      const ip = x && [...x.ifs.values()].find((i) => i.ip && E.inNet(i.ip, g.i.ip, g.i.len)).ip;
      return fail("a", `Source: nothing in the design has ${h(a.ip)}, so nothing can send from it.${x ? ` <button type="button" class="lk" data-use="${ip}">Send from ${h(name(x.id))} in the same network</button>` : ""}`);
    }
    if (a.ip === b.ip) return fail("b", "The source and the destination are the same address.");
    const app = $b("#pbApp").value,
      any = app === "TCP" || app === "UDP",
      port = any ? +$b("#pbPort").value : E.APPS[app].port || 0;
    if (any && !(port >= 1 && port <= 65535)) return (fail(null, "Give the port to test, from 1 to 65535."), $b("#pbPort").focus());
    set("a", a.ip);
    set("b", b.ip);
    Object.assign(S, { a: a.ip, b: b.ip, app, port });
    go(true);
    const u = new URL(location.href);
    for (const [k, v] of [["view", "sim"], ["from", S.a], ["to", S.b], ["with", app === "PING" ? "" : any ? app + ":" + port : app]]) v ? u.searchParams.set(k, v) : u.searchParams.delete(k);
    history.replaceState(null, "", u);
  }
  function go(show) {
    const o = owner(S.a);
    if (!o) return clear();
    const host = o.n.kind === "host";
    const r = PKT.test({ src: o.n.id, srcIp: S.a, dst: S.b, vrf: host ? undefined : o.i ? o.i.vrf : undefined, app: S.app, dport: S.port, sport: 49152 + (E.hash(S.a + S.b) % 16000) }, show);
    S.res = analyse(r);
    S.leg = S.res.fail ? S.res.fail.leg : 0;
    S.open = null;
    render();
    paint();
    if (show) PKT.playTest(S.res.keys, S.res.refused ? null : (S.res.fail || {}).ev);
  }
  /* the network under the test changed: the answer changes with it, without playing it again */
  function again() {
    if (S.res && box) go(false);
  }
  function clear() {
    S.res = null;
    if (box) $b("#pbRes").innerHTML = "";
    PKT.paintPath(null);
  }

  /* ------------------------------------------------------------------ reading the run */
  function analyse({ flow: f, events }) {
    const by = new Map(events.map((e) => [e.n, e]));
    const mine = events.filter((e) => e.type !== "ARP" && !e.flood);
    const chain = (e) => {
      const l = [];
      for (; e; e = by.get(e.par)) if (e.type !== "ARP" && !l.includes(e)) l.unshift(e);
      return l;
    };
    const lost = f.status !== "ok" && by.get(f.dropEv);
    const refused = f.code === "refused";
    const ends = mine.filter((e) => e.st === "accept");
    let end = lost && !refused ? lost : ends[ends.length - 1] || mine[mine.length - 1];
    const way = chain(end).filter((e, i, l) => e === end || !(e.st === "buffer" && l[i + 1] && l[i + 1].at === e.at));
    // each time it arrives somewhere, or stops, a stretch ends
    const legs = [[]];
    way.forEach((e, i) => {
      legs[legs.length - 1].push(e);
      if (e.st === "accept" && i < way.length - 1) legs.push([]);
    });
    const res = { f, legs, assumed: [], keys: [], refused };
    for (const l of legs)
      for (const e of l) {
        const k = PKT.itemOf(e);
        if (k && !res.keys.includes(k)) res.keys.push(k);
        if (e.policy && e.policy.assumed && !(e.fin && e.fin.ip && e.fin.ip.inner)) res.inner = res.inner || e;
        if (e.policy && e.policy.assumed && !res.assumed.some((x) => x.at === e.at)) res.assumed.push(e);
      }
    if (f.status !== "ok") {
      const ev = lost || end;
      const leg = Math.max(0, legs.findIndex((l) => l.includes(ev)));
      res.fail = { ev, leg, at: f.dropAt || (ev && ev.at) };
      res.why = explain(res, ev);
    }
    return res;
  }

  /* a port with no live cable: which of its cables, and what is wrong with it */
  function cableFault(id, port) {
    const n = net().nodes.get(id);
    for (const p of n.lags.get(port) || [port])
      for (const c of net().at.get(id + "|" + p) || []) {
        if (!net().plugged(c)) continue;
        const o = c.a[0] === id && c.a[1] === p ? c.b : c.a;
        if (PKT.ST.cut.has(c.id)) return { c, text: `The cable from ${p} to ${name(o[0])} ${o[1]} was cut here.` };
        if (!net().nodeUp(o[0])) return { c, node: o[0], text: `${p} goes to ${name(o[0])}, which is down: ${downWord(o[0])}.` };
        for (const [x, y] of [[id, p], o]) if ((net().nodes.get(x).ports.get(y) || {}).shut) return { c, shut: [x, y], text: `Port ${y} of ${name(x)} is shut down.` };
      }
    return { text: `No cable is planned on ${port}.` };
  }

  const edgesAt = (site) => [...net().nodes.values()].filter((e) => e.omp && e.site === site);
  /* why two SD-WAN routers have no tunnel: one sentence for each transport */
  const COLOR = { mpls: "MPLS", private1: "Private1" };
  function tunnelWhy(a, b, o) {
    const l = net().tunnelLost(a, b);
    const say = (x) => {
      const nm = name(x.n.id),
        t = `${COLOR[x.color] || x.color}: `;
      if (x.code === "ifdown") return t + `${x.i ? x.i.id : "the interface"} of ${nm} is down${x.i && x.i.shut ? " (shut in the configuration)" : x.i && x.i.port ? ". " + cableFault(x.n.id, x.i.port).text.replace(/\.$/, "") : ""}.`;
      if (x.code === "static") return t + `${nm} has no route in VPN 0 to ${x.dst} out of ${x.i.id}.`;
      if (x.code === "nh") {
        const w = owner(x.nh);
        return t + `${nm} gets no answer from its next hop ${x.nh}${w ? `, ${name(w.n.id)}${net().nodeUp(w.n.id) ? "" : ", which is down"}` : ""}.`;
      }
      if (x.code === "noroute") return t + `${nm} has no route to ${x.dst} in ${E.vrfName(x.n, x.vrf)}.`;
      return t + `the way to ${x.dst} goes round in a circle.`;
    };
    const at = [...new Set(l.map((x) => x.n.id))];
    if (o && at.length === 1) {
      o.cause = at[0];
      if (l.every((x) => x.code === "static")) o.fix = l.map((x) => `ip route 0.0.0.0 0.0.0.0 ${E.peer31(x.i.ip)}`);
    }
    return l.map((x) => "\u2022 " + say(x));
  }

  /* two interfaces that should share a VLAN and do not: walk the cables between them and stop at the
     first port that keeps the frame out */
  function vlanBreak(a, ai, b, bi) {
    const N = net(),
      long = (p) => p.replace(/^G(?=\d)/, "GigabitEthernet").replace(/^T(?=\d)/, "TenGigabitEthernet"),
      seen = new Set([a.id]),
      q = [];
    const sw = (n, port) => ((p) => p && p.mode !== "routed")(N.swp(n, port));
    const ends = (n, lp) => (N.members(n, lp).length > 1 ? N.farAll(n, lp) : [N.farOf(n, lp)]).filter(Boolean);
    if (ai.svi != null) q.push([[a, null, null]]);
    else for (const f of ends(a, ai.port)) q.push([[f.node, N.logical(f.node, f.toPort), null]]);
    let way = null;
    while (q.length && !way) {
      const l = q.shift(),
        [n, inp] = l[l.length - 1];
      if (n === b && (bi.svi != null || inp === bi.port)) way = l;
      else if (n.sw && (inp == null || sw(n, inp)) && (l.length === 1 || !seen.has(n.id))) {
        seen.add(n.id);
        for (const lp of N.lports(n)) if (lp !== inp && sw(n, lp)) for (const f of ends(n, lp)) if (!seen.has(f.node.id) || f.node === b) q.push([...l.slice(0, -1), [n, inp, lp], [f.node, N.logical(f.node, f.toPort), null]]);
      }
    }
    if (!way) return { text: `No cables that are up lead from ${name(a.id)} to ${name(b.id)}.` };
    let v = ai.svi != null ? ai.svi : null,
      tag = ai.tag,
      first = null;
    const at = (n, port, title, text, fix) => ({ id: n.id, port, title, text, fix });
    const want = bi.svi != null ? bi.svi : bi.tag;
    for (const [n, inp, outp] of way) {
      const last = n === b && outp == null;
      if (last && bi.svi == null) {
        if ((tag == null ? null : tag) === (bi.tag == null ? null : bi.tag)) return null;
        const got = tag == null ? `VLAN ${v}, untagged` : `VLAN ${tag}`;
        if (first && first.p.mode === "access" && want != null) return at(first.n, first.port, `${first.port} of ${name(first.n.id)} is in the wrong VLAN`, `It puts ${name(a.id)} in VLAN ${v}, and ${name(b.id)} has ${bi.ip} in VLAN ${want}, on ${bi.id}.`, [`interface ${long(first.port)}`, ` switchport access vlan ${want}`]);
        return at(n, inp, `${name(b.id)} is in another VLAN`, `The frame reaches it in ${got}, and its ${bi.id} listens ${bi.tag == null ? "to untagged frames" : "in VLAN " + bi.tag}.`);
      }
      if (inp != null) {
        const p = N.swp(n, inp),
          t = p.mode === "access" ? p.vlan : tag == null ? p.native : tag;
        first = first || { n, port: inp, p };
        v = N.classify(n, inp, tag);
        if (v == null) {
          if (p.mode === "access" && tag == null && want != null && t !== want) return at(n, inp, `${inp} of ${name(n.id)} is in the wrong VLAN`, `It puts ${name(a.id)} in VLAN ${t}, and ${name(b.id)} has ${bi.ip} in VLAN ${want}, on ${bi.id}.`, [`interface ${long(inp)}`, ` switchport access vlan ${want}`]);
          if (!N.hasVlan(n, t)) return at(n, inp, `VLAN ${t} does not exist on ${name(n.id)}`, `A frame of VLAN ${t} arrives on ${inp} and the switch drops it.`, [`vlan ${t}`]);
          if (p.mode === "access") return at(n, inp, `${inp} of ${name(n.id)} is in the wrong VLAN`, `It is an access port in VLAN ${p.vlan}, and the frame arrives tagged ${tag}.`);
          if (N.blocked.has(`${n.id}|${inp}|${t}`)) continue;
          return at(n, inp, `VLAN ${t} is not allowed on ${inp} of ${name(n.id)}`, `The trunk drops every frame of VLAN ${t}.`, [`interface ${long(inp)}`, ` switchport trunk allowed vlan add ${t}`]);
        }
      }
      if (last) {
        if (v === bi.svi) return null;
        return first && first.p.mode === "access" ? at(first.n, first.port, `${first.port} of ${name(first.n.id)} is in the wrong VLAN`, `It puts ${name(a.id)} in VLAN ${v}, and ${name(b.id)} has ${bi.ip} on ${bi.id}.`, [`interface ${long(first.port)}`, ` switchport access vlan ${bi.svi}`]) : null;
      }
      if (!N.carries(n, outp, v)) {
        const p = N.swp(n, outp);
        if (!N.hasVlan(n, v)) return at(n, outp, `VLAN ${v} does not exist on ${name(n.id)}`, "The switch has nowhere to put the frame.", [`vlan ${v}`]);
        if (N.blocked.has(`${n.id}|${outp}|${v}`)) return null;
        if (p.mode === "access") return at(n, outp, `${outp} of ${name(n.id)} is in the wrong VLAN`, `It is in VLAN ${p.vlan}, and the network of ${bi.ip} is VLAN ${v} here.`, [`interface ${long(outp)}`, ` switchport access vlan ${v}`]);
        return at(n, outp, `VLAN ${v} is not allowed on ${outp} of ${name(n.id)}`, `The trunk to ${name((way[way.findIndex((x) => x[0] === n) + 1] || [b])[0].id)} drops every frame of VLAN ${v}.`, [`interface ${long(outp)}`, ` switchport trunk allowed vlan add ${v}`]);
      }
      tag = N.egressTag(n, outp, v);
    }
    return null;
  }

  /* what is wrong, in words, with what proves it and what to look at on the real device */
  function explain(res, ev) {
    const f = res.f,
      I = f.info || {},
      n = net().nodes.get(res.fail.at),
      nm = name(res.fail.at);
    /* cause: the device to look at, when it is not the one that dropped the packet */
    const o = { cause: null, title: `The packet stops at ${nm}`, text: String(f.why || (ev && ev.why) || "").replace(res.fail.at + ": ", ""), more: [], cmds: [], tab: null };
    if (!n) return o;
    /* the far end took the packet and cannot answer: that is the way back failing at its first step */
    const stuck = !!ev && res.fail.leg === 0 && f.code !== "refused" && n.id !== f.src && holders(S.b).includes(n) && !["power", "ifdown", "link"].includes(f.code);
    const back = stuck || res.fail.leg % 2 === 1;
    const ip = ev && ev.fin && ev.fin.ip ? ev.fin.ip.inner || ev.fin.ip : null;
    const src = (ip && ip.src) || (back ? S.b : S.a),
      dst = I.dst || (ip && ip.dst) || (back ? S.a : S.b);
    const nic = I.iface && n.ifs.get(I.iface),
      vrf = I.vrf || (nic && nic.vrf);
    if (f.code === "noroute") {
      o.title = `${nm} has no route to ${dst}`;
      o.text = "";
      const g = gates(dst).filter((x) => x.n !== n),
        live = g.find((x) => net().active(x.n.id));
      const x = live || g[0];
      if (!x) o.more.push(`No device in the design has a network that holds ${dst}.`);
      else {
        const where = `That address is in ${E.netOf(x.i.ip, x.i.len)}/${x.i.len}, behind ${name(x.n.id)} at ${siteOf(x.n)}`;
        if (!live || !net().ifUp(x.n, x.i)) o.cause = x.n.id;
        if (!live) o.more.push(`${where}, and that device is down: ${downWord(x.n.id)}.`);
        else if (!net().ifUp(x.n, x.i)) o.more.push(`${where}, whose ${x.i.id} is down.`);
        else if (n.omp && vrf !== "0") {
          const say = net().edges.filter((e) => e !== n && ((r) => r && r.len && r.code !== "m")(net().lookup(e, vrf, dst)));
          const who = say.map((e) => name(e.id)).join(" and "),
            s = say.length > 1 ? "" : "s";
          const off = edgesAt(x.n.site).filter((e) => !net().nodeUp(e.id));
          if (!say.length && off.length) {
            o.cause = off[0].id;
            o.more.push(`${where}. ${off.map((e) => name(e.id)).join(" and ")}, the SD-WAN router${off.length > 1 ? "s" : ""} of that site, ${off.length > 1 ? "are" : "is"} down: ${downWord(off[0].id, off.length > 1)}.`);
          } else if (!say.length) o.more.push(`${where}. No SD-WAN router that is up has a route to it to announce.`);
          else if (say.some((e) => net().tunnel(n, e))) o.more.push(`${where}. ${who} know${s} it, but do${s ? "es" : ""} not announce it here.`);
          else o.more.push(`${where}. ${who} announce${s} it, but no SD-WAN tunnel to ${say.length > 1 ? "them" : "it"} is up:`, ...tunnelWhy(n, say[0], o));
        } else {
          /* it learns the other sites from the SD-WAN routers beside it */
          const all = edgesAt(n.site),
            mine = all.filter((e) => net().active(e.id)),
            far = net().edges.find((e) => e.site === x.n.site);
          if (all.length && !mine.length) {
            o.cause = all[0].id;
            o.more.push(`${where}. ${all.map((e) => name(e.id)).join(" and ")}, the SD-WAN router${all.length > 1 ? "s" : ""} here, ${all.length > 1 ? "are" : "is"} down: ${downWord(all[0].id, all.length > 1)}.`);
          } else if (n.omp || !mine.length || !far || far.site === n.site) o.more.push(`${where}, and nothing brings that network to this table.`);
          else if (!mine.some((e) => net().tunnel(e, far))) o.more.push(`${where}. The SD-WAN routers here have no tunnel to ${name(far.id)}:`, ...tunnelWhy(mine[0], far, o));
          else o.more.push(`${where}. ${mine.map((e) => name(e.id)).join(" and ")} can reach it, but ${nm} does not learn it from ${mine.length > 1 ? "them" : "it"}: check OSPF between them.`);
        }
      }
      o.table = [n, vrf];
      o.tab = "rt";
    } else if (f.code === "nogw") {
      o.title = `${nm} has no way out of its network`;
      const i = [...n.ifs.values()].find((x) => x.ip);
      if (i && !net().ifUp(n, i)) {
        o.title = `${nm} has no link`;
        o.text = i.port ? cableFault(n.id, i.port).text : "Its network card is down.";
      } else o.text = `${dst} is not in its own network, and it has no default gateway to send it to.`;
      o.tab = "ip";
    } else if (f.code === "noip") o.title = `${nm} has no address`;
    else if (f.code === "arp" || f.code === "arpfirst") {
      const w = owner(I.nh);
      o.title = f.code === "arpfirst" ? "The first packet is lost while the address is resolved" : `Nothing answers for ${I.nh}`;
      if (f.code === "arpfirst") o.more.push("This is normal with empty tables. Press Check again: the next one gets through.");
      else if (!w) o.more.push(`${nm} is on that network and asked for it. Nothing in the port mapping or the IP list has that address.`);
      else if (!net().nodeUp(w.n.id)) o.more.push(`${w.on || name(w.n.id)} has that address and is down: ${downWord(w.n.id)}.`);
      else if (w.i && !net().ifUp(w.n, w.i)) o.more.push(`${name(w.n.id)} has that address, but ${w.i.shut ? `its ${w.i.id} is shut down in the configuration.` : w.i.port ? "it has no link. " + cableFault(w.n.id, w.i.port).text : `its ${w.i.id} is down.`}`);
      else {
        const x = nic && w.i ? vlanBreak(n, nic, w.n, w.i) : null;
        if (x && x.title) {
          o.title = x.title;
          o.cause = x.id;
          o.vlan = true;
          o.fix = x.fix;
          o.more = [`${nm} asked who has ${I.nh} and got no answer, so the packet was never sent.`];
          o.text = x.text;
        } else o.more.push(x ? x.text : `${name(w.n.id)} has that address and is up, and the VLAN reaches it. The address or the mask on one of the two is wrong.`);
      }
      if (w && f.code === "arp" && !o.cause) o.cause = w.n.id;
      o.tab = "arp";
    } else if (f.code === "vlan" || f.code === "tag") {
      const v = I.vlan ?? I.tag;
      o.title = `VLAN ${v} does not pass ${nm}`;
      if (I.port && n.sw && n.sw[I.port] && n.sw[I.port].mode === "trunk") o.fix = [`interface ${I.port.replace(/^G(?=\d)/, "GigabitEthernet")}`, ` switchport trunk allowed vlan add ${v}`];
      if (n.sw && !net().hasVlan(n, +v)) o.fix = [`vlan ${v}`];
      o.tab = "if";
    } else if (["nocable", "link", "ifdown"].includes(f.code)) {
      const i = I.iface && n.ifs.get(I.iface),
        p = I.port || (i && i.port) || null;
      o.title = p ? `${p} of ${nm} has no link` : `The link at ${nm} is down`;
      const w = p ? cableFault(n.id, p) : null;
      if (w) o.more.push(w.text);
      if (i && i.shut) o.more.push(`${i.id} is shut down in the configuration.`);
      if ((w && w.shut && w.shut[0] === n.id) || (i && i.shut)) o.fix = [`interface ${String(i && i.shut ? i.id : w.shut[1]).replace(/^G(?=\d)/, "GigabitEthernet")}`, " no shutdown"];
      o.tab = n.kind === "host" ? "ip" : "if";
    } else if (f.code === "power") {
      o.title = `${nm} is down`;
      o.text = downWord(n.id) + ".";
    } else if (f.code === "tunnel") {
      o.title = `No SD-WAN tunnel from ${nm} to ${name(I.peer)}`;
      o.more.push("The route is there, and the tunnel is not:", ...tunnelWhy(n, net().nodes.get(I.peer), o));
      o.tab = "tun";
    } else if (f.code === "policy") {
      o.title = `${nm} blocks it`;
      o.text = ev.why;
      if (!I.rule) o.more.push("“When no rule matches” is set to deny.");
      if (ev.fin && ev.fin.ip && ev.fin.ip.inner) o.more.push(`What it blocks is the SD-WAN tunnel itself, ${ev.fin.ip.src} to ${ev.fin.ip.dst}. On the real network the tunnel would not come up, and the router before it would have no route.`);
      o.tab = "pol";
    } else if (f.code === "ttl") {
      o.title = "The packet goes round in a circle";
      o.more.push(`It crossed ${plural(255, "router")} without arriving: two devices send ${dst} to each other.`);
      o.tab = "rt";
    } else if (f.code === "refused") {
      o.title = `${nm} refuses ${f.proto} ${I.port}`;
      o.text = `The network carries it there and back. ${nm} answers that nothing listens on that port.`;
      o.more.push(n.kind === "host" ? "Look at the service and at the firewall on the machine itself." : "A network device answers on SSH and HTTPS only here.");
      o.tab = n.kind === "host" ? "srv" : null;
    } else if (f.code === "stp") o.tab = "if";
    if (back && !res.refused) o.more.unshift(`The packet did arrive at ${name(res.legs[0][res.legs[0].length - 1].at)}. It is the answer that is lost${stuck ? "" : ", on its way back"}.`);
    const seen = f.code === "policy" ? ends(ev) : { src, dst };
    o.cmds = o.vlan ? ["show vlan brief", "show interfaces trunk", "show mac address-table"] : commands(n, f.code, { ...I, ...seen, vrf });
    o.cmdsOn = name(o.vlan ? o.cause : n.id);
    o.fixOn = o.cause || n.id;
    if (o.cause === n.id) o.cause = null;
    return o;
  }
  /* the addresses a device sees: inside the tunnel's path, those of the tunnel */
  const ends = (e) => {
    const ip = e.fin && !e.decap ? e.fin.ip : null;
    return ip ? { src: ip.src, dst: ip.dst } : { src: S.a, dst: S.b };
  };
  /* the same question, asked of the real device */
  function commands(n, code, x) {
    const v = x.vrf && x.vrf !== "0" ? ` vrf ${x.vrf}` : "";
    if (n.kind === "fw") {
      const vd = ["config vdom", `edit ${x.vrf || E.defaultVrf(n)}`];
      if (code === "noroute") return [...vd, `get router info routing-table details ${x.dst}`];
      if (code === "arp") return [...vd, "get system arp"];
      if (["nocable", "ifdown", "link"].includes(code)) return ["get system interface physical"];
      return debugFlow(x.vrf || E.defaultVrf(n), x.src, x.dst);
    }
    if (n.kind === "host") return code === "refused" ? [`netstat -ano | findstr :${x.port}`] : ["ipconfig /all", "arp -a"];
    const nh = x.nh || x.dst;
    return (
      {
        noroute: n.kind === "router" && v ? [`show ip route${v} ${x.dst}`, `show sdwan omp routes vpn ${x.vrf}`, "show sdwan bfd sessions"] : [`show ip route ${x.dst}`, "show ip ospf neighbor"],
        arp: [`show ip arp${v} ${nh}`, ...(n.sw ? ["show mac address-table", "show interfaces trunk"] : [])],
        vlan: ["show vlan brief", "show interfaces trunk"],
        tag: ["show ip interface brief"],
        stp: [`show spanning-tree vlan ${x.vlan}`],
        nocable: [n.sw ? "show interfaces status" : "show ip interface brief", "show cdp neighbors"],
        link: [n.sw ? "show interfaces status" : "show ip interface brief", "show cdp neighbors"],
        ifdown: [n.sw ? "show interfaces status" : "show ip interface brief"],
        tunnel: ["show sdwan bfd sessions", "show sdwan control connections"],
        ttl: [`show ip route${v} ${x.dst}`, `traceroute${v} ${x.dst}`],
      }[code] || []
    );
  }
  const debugFlow = (vdom, src, dst) => ["config vdom", `edit ${vdom}`, "diagnose debug reset", `diagnose debug flow filter saddr ${src}`, `diagnose debug flow filter daddr ${dst}`, "diagnose debug flow show function-name enable", "diagnose debug flow trace start 10", "diagnose debug enable"];

  /* ------------------------------------------------------------------ one line for each device */
  const CODE = { C: "connected", S: "static", O: "OSPF", E2: "OSPF", m: "OMP", H: "default gateway" };
  function ports(e) {
    const inp = e.inPort,
      out = e.outs[0] && e.outs[0].port;
    return [inp && "in " + inp, out && "out " + out].filter(Boolean).join(", ");
  }
  function line(e, first, last) {
    const n = net().nodes.get(e.at),
      r = e.route,
      f = S.res.f;
    if (e === (S.res.fail || {}).ev && !S.res.refused) return S.res.why.title === `The packet stops at ${name(e.at)}` ? e.why || f.why : S.res.why.title;
    if (n.kind === "host") {
      if (first && e.st !== "accept") return !r ? "" : r.code === "C" ? "Sends it on its own network" : `Sends it to its gateway, ${e.nh}`;
      return e.at === f.src ? "The answer is back" : S.res.refused ? "It arrived, and is refused" : "It arrived";
    }
    const dec = e.decap ? `Leaves the ${COLOR[e.decap.color] || e.decap.color} tunnel. ` : "";
    if (e.tunnel) return `${dec}${r.net}/${r.len} over OMP: into the ${COLOR[e.tunnel.color] || e.tunnel.color} tunnel to ${name(e.tunnel.to)}`;
    if (r) {
      const p = e.policy ? (e.policy.assumed ? "Taken as permitted. " : e.policy.session ? "Known session. " : e.policy.rule ? `Policy ${e.policy.rule} permits. ` : "") : "";
      return `${dec}${p}${r.net}/${r.len}, ${CODE[r.code] || r.code}${n.kind === "fw" && e.outIf ? ", out of " + e.outIf : ""}`;
    }
    if (last && e.st === "accept") return e.at === f.src ? "The answer is back" : "It arrived";
    const v = n.sw && e.fin ? net().classify(n, net().logical(n, e.inPort), e.fin.tag) : null;
    return v != null ? `Switched in VLAN ${v}` : "";
  }
  /* the lines of the configuration this device used for this packet */
  function config(e) {
    const n = net().nodes.get(e.at),
      out = [];
    if (n.kind === "host") {
      const i = [...n.ifs.values()].find((x) => x.ip),
        g = n.routes.find((x) => x.len === 0);
      return i ? [`IP address   ${i.ip}`, `Subnet mask  ${E.maskOf(i.len)}`, `Gateway      ${g ? g.via : "none"}`] : [];
    }
    const lp = e.inPort && net().logical(n, e.inPort),
      inI = lp != null && e.fin && (!n.sw || (n.sw[lp] || {}).mode === "routed") ? net().ifFor(n, lp, e.fin.tag) : null,
      outI = e.outIf ? n.ifs.get(e.outIf) : null,
      fw = n.kind === "fw";
    const put = (i, port) => {
      const key = i ? i.id : port;
      if (!key || out.some((l) => l.key === key)) return;
      const t = !fw && SIMX.ifText(n.dev, key);
      const l = t || (i && i.ip ? (fw ? [`edit "${i.id}"`, `    set vdom "${i.vrf}"`, `    set ip ${i.ip} ${E.maskOf(i.len)}`, ...(i.tag != null ? [`    set vlanid ${i.tag}`] : []), "next"] : [`interface ${i.id}`, ` ip address ${i.ip} ${E.maskOf(i.len)}`]) : null);
      if (l) out.push({ key, l });
    };
    put(inI, inI ? null : e.inPort);
    put(outI, null);
    if (!fw && e.outs[0]) put(null, e.outs[0].port);
    const L = out.flatMap((x) => [...x.l, fw ? "" : "!"]);
    const r = e.route;
    if (r) {
      const via = e.nh || "";
      const v = n.kind === "router" && r.vrf !== "0" ? `vrf ${r.vrf} ` : "";
      L.push(r.code === "S" && !fw ? `ip route ${v}${r.net} ${E.maskOf(r.len)} ${via}` : `${fw ? "#" : "!"} ${r.net}/${r.len} ${CODE[r.code] || ""}${e.tunnel ? " from " + name(e.tunnel.to) : r.code === "C" ? "" : ", next hop " + via}`);
    }
    if (e.policy && e.policy.rule) {
      const x = ((n.policy || {}).rules || []).find((y) => y.id === e.policy.rule);
      if (x) L.push(`# policy ${x.id}: ${x.src} to ${x.dst}, ${x.svc}, ${x.action}`);
    }
    while (L.length && ["!", ""].includes(L[L.length - 1])) L.pop();
    return L;
  }

  /* ------------------------------------------------------------------ the answer */
  const cmdBox = (t, l, more) => `<details class="pb-c"><summary>${t}</summary><pre>${h(l.join("\n"))}</pre><button type="button" data-copy="${h(l.join("\n"))}">Copy</button>${more || ""}</details>`;
  function legHtml(l, k) {
    const res = S.res;
    let inside = false;
    const rows = l.map((e, i) => {
      const n = net().nodes.get(e.at),
        bad = res.fail && e === res.fail.ev && !res.refused;
      const tun = inside;
      if (e.decap) inside = false;
      if (e.tunnel) inside = true;
      const kind = n.role === "host" ? "host" : n.kind === "router" ? "router" : n.kind === "fw" ? "fw" : "switch";
      return `<li class="${bad ? "bad" : ""}${tun && !e.decap ? " tun" : ""}" data-n="${e.n}"><button type="button" class="hp" data-hop="${e.n}" aria-expanded="${S.open === e.n}"><i class="no k-${kind}">${i + 1}</i><span><b>${h(name(e.at))}</b>${ports(e) ? `<small>${h(ports(e))}</small>` : ""}<em>${h(line(e, i === 0, i === l.length - 1))}</em></span></button>${S.open === e.n ? detail(e) : ""}</li>`;
    });
    return `<ol class="pb-h" data-leg="${k}">${rows.join("")}</ol>`;
  }
  function detail(e) {
    const c = config(e),
      steps = [...e.in, ...e.out].map((x) => x[1]);
    const n = net().nodes.get(e.at);
    return `<div class="hd2">${c.length ? `<h4>Configuration it uses</h4><pre>${h(c.join("\n"))}</pre>` : ""}<h4>What it does</h4><ul>${steps.map((x) => `<li>${h(x)}</li>`).join("")}</ul><p><button type="button" data-dev="${e.n}">Open device</button>${n.kind !== "host" && SIMX.canCli(n.dev) ? `<button type="button" data-cli="${e.n}">Open CLI</button>` : ""}<button type="button" data-pdu="${e.n}">Headers</button></p></div>`;
  }
  const same = (a, b) => a.length === b.length && a.every((e, i) => e.at === b[b.length - 1 - i].at);
  function render() {
    const R = S.res;
    if (!R) return;
    const f = R.f,
      ok = f.status === "ok",
      A = owner(S.a),
      B = owner(S.b),
      nameA = A ? A.name : S.a;
    let nameB = B ? B.name : S.b;
    const tcp = f.proto === "TCP";
    const two = ok ? holders(S.b) : [],
      dup = two.length > 1 ? ` <b>${h(two.map((n) => name(n.id)).join(" and "))} have ${h(S.b)}</b>: this is the one the routing prefers, and the others cannot be reached by it.` : "";
    if (two.length > 1) nameB = name(R.legs[0][R.legs[0].length - 1].at);
    const colors = [...new Set(R.legs.slice(0, 2).flat().filter((e) => e.tunnel).map((e) => e.tunnel.color))];
    let top = "";
    if (ok) {
      const there = R.legs[0].length - 1,
        back = R.legs[1] ? R.legs[1].length : 0;
      top = `<div class="pb-v ok"><b>${h(nameA)} reaches ${h(nameB)}</b><p>${f.app === "PING" ? "Ping answers" : `${f.proto} ${f.dport} gets there${back ? " and back" : ""}`}: ${plural(there, "step")} there${back ? `, ${back} back` : ""}${colors.length ? `, over ${colors.map((c) => COLOR[c] || c).join(" and ")}` : A && B && A.n.site === B.n.site ? ", inside the site" : ", without the SD-WAN"}.${dup}${f.app !== "PING" && B && B.n.kind === "host" ? ` Whether ${h(nameB)} runs a service on port ${f.dport} is not in the design.` : ""}</p></div>`;
    } else {
      const w = R.why;
      top = `<div class="pb-v no"><b>${h(w.title)}</b>${[w.text, ...w.more]
          .filter((x, i, l) => x && l.indexOf(x) === i)
          .map((x) => (x[0] === "\u2022" ? `<p class="li">${h(x.slice(2))}</p>` : `<p>${h(x)}</p>`))
          .join("")}
        ${w.table ? table(...w.table) : ""}
        <p class="pb-a">${w.cause ? `<button type="button" data-cause="${h(w.cause)}">Open ${h(name(w.cause))}</button>` : ""}${w.tab && !w.vlan ? `<button type="button" data-tab="${w.tab}">${{ rt: "Its routing table", pol: "Its firewall rules", if: "Its interfaces", arp: "Its ARP table", tun: "Its tunnels", ip: "Its IP settings", srv: "Its services" }[w.tab]}</button>` : ""}${!w.vlan && SIMX.canCli((net().nodes.get(R.fail.at) || {}).dev) ? `<button type="button" data-cli="${R.fail.ev.n}">Open CLI</button>` : ""}</p>
        ${w.fix ? cmdBox("What would fix it on " + h(name(w.fixOn)), ["configure terminal", ...w.fix, "end"], SIMX.canCli(net().nodes.get(w.fixOn).dev) ? '<button type="button" data-do="fix">Try it here</button>' : "") : ""}${w.cmds.length ? cmdBox("Check it on the real " + h(w.cmdsOn), w.cmds) : ""}</div>`;
    }
    const fwNote = R.assumed.length
      ? `<details class="pb-n"${S.why ? " open" : ""}><summary>${R.assumed.map((e) => h(name(e.at))).join(" and ")} may block it: ${R.assumed.length > 1 ? "their" : "its"} rules are not known here</summary><p>The FortiGate rules are not in the design files, so ${R.assumed.length > 1 ? "these firewalls are" : "this firewall is"} taken to permit it.</p><p class="pb-a">${R.assumed.map((e) => `<button type="button" data-rules="${e.n}">Add rules${R.assumed.length > 1 ? " on " + h(name(e.at).replace(/^.*-/, "")) + ", " + h(siteOf(net().nodes.get(e.at))) : ""}</button>`).join("")}</p>${cmdBox("See the real decision on the FortiGate", ((e) => debugFlow(e.route ? e.route.vrf : "SERVICE", ends(e).src, ends(e).dst))(R.inner || R.assumed[0]))}</details>`
      : "";
    /* the first stretch, the answer, and a word about the rest */
    const L = R.legs,
      title = (k) => (k === 0 ? "Way there" : k === 1 ? (R.fail && R.fail.leg === 0 ? "The sender is told" : "Way back") : k % 2 ? "Next answer" : "Next request");
    const show = L.map((l, k) => k).filter((k) => k < 2 || (R.fail && R.fail.leg === k));
    const secs = show
      .map((k) => {
        const mirror = k === 1 && ok && same([L[0][L[0].length - 1], ...L[1]], L[0]);
        const l = k ? [...L[k]] : L[k];
        const open = k === S.leg;
        return `<section class="pb-s"><button type="button" class="lg" data-lg="${k}" aria-expanded="${open}">${title(k)}<span>${mirror ? "the same devices" : plural(l.length, "device")}</span></button>${open ? legHtml(l, k) : ""}</section>`;
      })
      .join("");
    const rest = L.length > 2 && !(R.fail && R.fail.leg > 1) ? `<p class="pb-m">The rest of the ${tcp ? "TCP " : ""}exchange takes the same ways. The event list has all of it.</p>` : "";
    $b("#pbRes").innerHTML = `${top}${secs}${fwNote}${rest}<div class="pb-t"><button type="button" data-do="replay">Play again</button><button type="button" data-do="3d">See it in 3D</button><button type="button" data-do="real">Ping both for real</button><button type="button" data-do="clear">Clear</button></div><p class="pb-m" id="pbReal" hidden></p><p class="pb-m">Worked out from the port mapping, the IP list and the low level design${PKT.ST.live ? ", with what NetTwin sees down now" : ""}. The devices themselves are not read.</p>`;
    mark(PKT.ST.cursor);
  }
  function table(n, vrf) {
    const l = (n.rib.get(vrf) || []).slice().sort((a, b) => E.ip2n(a.net) - E.ip2n(b.net));
    if (!l.length) return `<p class="pb-m">${h(E.vrfName(n, vrf))} is empty.</p>`;
    return `<details class="pb-c"><summary>The routes it has in ${h(E.vrfName(n, vrf))} (${l.length})</summary><pre>${h(l.map((r) => `${(r.code + "  ").slice(0, 3)}${(r.net + "/" + r.len).padEnd(19)}${r.peers ? r.peers.map(name).join(", ") : r.hops.map((x) => x.via || x.iface).join(", ")}`).join("\n"))}</pre></details>`;
  }

  /* ------------------------------------------------------------------ on the drawing */
  function paint() {
    const R = S.res;
    if (!R) return PKT.paintPath(null);
    const num = new Map(),
      leg = R.legs[S.leg] || R.legs[0];
    leg.forEach((e, i) => {
      const k = PKT.itemOf(e);
      if (k) num.set(k, [...(num.get(k) || []), i + 1]);
    });
    const cables = new Set();
    for (const l of R.legs) for (const e of l) if (e.cable) cables.add(e.cable);
    const bad = new Set();
    if (R.fail && !R.refused) {
      bad.add(PKT.itemOf(R.fail.ev));
      if (R.why.cause) bad.add(PKT.iconOf(R.why.cause));
    }
    PKT.paintPath({ num, keys: new Set([...R.keys, ...bad]), cables, bad });
  }
  /* the list follows the packet while it plays */
  function mark(t) {
    if (!S.res || !box) return;
    let last = null;
    for (const l of S.res.legs) for (const e of l) if (e.t <= t) last = e;
    box.querySelectorAll(".pb-h li").forEach((li) => {
      const e = S.res.legs.flat().find((x) => x.n === +li.dataset.n);
      li.classList.toggle("wait", !!e && e.t > t);
      li.classList.toggle("now", !!last && e === last);
    });
  }
  async function act(ev) {
    const b = ev.target.closest("button");
    if (!b) return;
    const D = b.dataset,
      R = S.res,
      evt = (n) => R.legs.flat().find((e) => e.n === +n),
      item = (e) => PKT.items().get(PKT.itemOf(e));
    if (D.lg || D.hop) S.why = !!box.querySelector(".pb-n[open]");
    if (D.copy != null) {
      const ok = await SHELL.copy(D.copy);
      b.textContent = ok ? "Copied" : "Mark the text to copy it";
      setTimeout(() => (b.textContent = "Copy"), 1500);
    } else if (D.hop) {
      S.open = S.open === +D.hop ? null : +D.hop;
      render();
      PKT.goto(evt(D.hop));
      const li = box.querySelector(`li[data-n="${D.hop}"]`);
      if (li) (li.scrollIntoView({ block: "nearest" }), li.querySelector("button").focus({ preventScroll: true }));
    } else if (D.lg) {
      S.leg = S.leg === +D.lg ? -1 : +D.lg;
      render();
      paint();
    } else if (D.cause) WIN.device(PKT.items().get(PKT.iconOf(D.cause)), R.why.vlan ? "if" : undefined);
    else if (D.tab) WIN.device(item(R.fail.ev), D.tab);
    else if (D.rules) WIN.device(item(evt(D.rules)), "pol");
    else if (D.dev) WIN.device(item(evt(D.dev)));
    else if (D.cli) SIMX.open(net().nodes.get(evt(D.cli).at).dev);
    else if (D.pdu) WIN.pdu(+D.pdu);
    else if (D.do === "fix") {
      /* typed into the simulated CLI: nothing leaves this page. The model changes and the test runs again */
      const d = net().nodes.get(R.why.fixOn).dev;
      for (const l of ["end", "enable", "configure terminal", ...R.why.fix, "end"]) SIMX.run(d.name, l.trim());
      SIMX.close();
      if (!S.res || S.res === R) again();
    } else if (D.do === "replay") PKT.playTest(R.keys, R.refused ? null : (R.fail || {}).ev);
    else if (D.do === "clear") {
      clear();
      PKT.resetRun();
    } else if (D.do === "3d") {
      const n = owner(S.a).n;
      PKT.to3d({ src: n.id, dst: S.b, app: S.app, vrf: n.kind === "host" ? undefined : PKT.vrfFor(n.id, S.b) });
    } else if (D.do === "real") real(b);
  }
  /* the server pings the two ends, each on its own: it cannot stand in the place of the source */
  async function real(b) {
    const p = $b("#pbReal"),
      ends = [S.a, S.b];
    b.disabled = true;
    p.hidden = false;
    p.textContent = "Pinging both from the NetTwin server…";
    const one = async (ip) => {
      try {
        const r = await fetch("/api/tools/ping", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ip }) }),
          j = await r.json();
        return !r.ok ? `${ip}: ${j.detail || "refused"}` : `${j.demo ? "Demo data: " : ""}${ip} ${j.alive ? `answers, ${j.avg_ms} ms` : "does not answer"}`;
      } catch (e) {
        return `${ip}: the server could not be reached`;
      }
    };
    const t = await Promise.all(ends.map(one));
    if (p.isConnected) p.textContent = `From the NetTwin server, not from the source: ${t.join(". ")}.`;
    b.disabled = false;
  }

  /* /3d/?view=sim&from=IP&to=IP&with=HTTPS or TCP:8080 */
  function fromUrl(q) {
    const [app, port] = String(q.get("with") || "PING").split(":");
    if (q.get("from")) set("a", q.get("from"));
    if (q.get("to")) set("b", q.get("to"));
    if (E.APPS[app]) {
      $b("#pbApp").value = app;
      $b("#pbPort").hidden = !["TCP", "UDP"].includes(app);
      $b("#pbPort").value = port || "";
    }
    if (q.get("from") && q.get("to")) check();
    else if (q.get("from")) $b("#pbb").focus();
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-use]");
    if (b && box && box.contains(b)) (set("a", b.dataset.use), check());
  });

  /* from the window of a device: fill one end, and check once both are there */
  function use(k, ip) {
    set(k, ip);
    const o = k === "a" ? "b" : "a";
    if ($b("#pb" + o).value) check();
    else $b("#pb" + o).focus();
  }

  return { mount, take, set, use, check, again, clear, mark, fromUrl, asking: () => !!S.ask, stopAsking: () => S.ask && ask(null), result: () => S.res, why, on: () => !!S.res };
})();
