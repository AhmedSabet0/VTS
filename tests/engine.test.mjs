/* Unit tests of the packet simulator engine on small invented networks.
   Run: node --test tests/ */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const E = createRequire(import.meta.url)("../web3d/assets/js/sim/engine.js");

const host = (id, ip, gw, o = {}) => ({
  id,
  kind: "host",
  ports: [{ id: "Eth1" }],
  ifs: ip ? [{ id: "Eth1", vrf: "h", port: "Eth1", tag: o.tag ?? null, ip, len: o.len || 24 }] : [],
  routes: gw ? [{ vrf: "h", net: "0.0.0.0", len: 0, via: gw }] : [],
  ...o,
});
const acc = (vlan) => ({ mode: "access", vlan });
const trunk = (allowed = "all") => ({ mode: "trunk", allowed });
const cable = (id, a, b, o = {}) => ({ id, a: a.split(":"), b: b.split(":"), ...o });

/* PC1, PC2 (VLAN 10) and PC3 (VLAN 20) on SW1, trunk to SW2 with PC4 (VLAN 10), router on a stick */
function lan(o = {}) {
  return new E.Net({
    warm: o.warm,
    nodes: [
      host("PC1", "10.0.10.1", "10.0.10.254"),
      host("PC2", "10.0.10.2", "10.0.10.254"),
      host("PC3", "10.0.20.3", "10.0.20.254"),
      host("PC4", "10.0.10.4", "10.0.10.254"),
      {
        id: "SW1",
        kind: "switch",
        vlans: new Set([1, 10, 20]),
        ports: ["1", "2", "3", "24", "23"].map((id) => ({ id })),
        sw: { 1: acc(10), 2: acc(10), 3: acc(20), 24: trunk(), 23: trunk(o.allowed || "all") },
      },
      { id: "SW2", kind: "switch", vlans: new Set([1, 10, 20]), ports: [{ id: "1" }, { id: "24" }], sw: { 1: acc(10), 24: trunk() } },
      {
        id: "R1",
        kind: "router",
        ports: [{ id: "G0" }],
        ifs: [
          { id: "G0.10", port: "G0", tag: 10, vrf: "0", ip: "10.0.10.254", len: 24 },
          { id: "G0.20", port: "G0", tag: 20, vrf: "0", ip: "10.0.20.254", len: 24 },
        ],
      },
    ],
    cables: [
      cable("c1", "PC1:Eth1", "SW1:1"),
      cable("c2", "PC2:Eth1", "SW1:2"),
      cable("c3", "PC3:Eth1", "SW1:3"),
      cable("c4", "SW1:24", "SW2:24"),
      cable("c5", "PC4:Eth1", "SW2:1"),
      cable("c6", "SW1:23", "R1:G0"),
    ],
  }).converge();
}
const fire = (net, p, o) => {
  const r = new E.Run(net, o);
  const f = r.send(p);
  r.drain();
  return { r, f };
};
const route = (r, f) => r.events.filter((e) => e.flow === f.id && e.type !== "ARP").map((e) => e.at);

test("same VLAN: the ping stays in layer 2 and never touches the router", () => {
  const { r, f } = fire(lan(), { src: "PC1", dst: "10.0.10.4" });
  assert.equal(f.status, "ok");
  assert.deepEqual(route(r, f), ["PC1", "SW1", "SW2", "PC4", "SW2", "SW1", "PC1"]);
});

test("between VLANs: up to the router and back down, TTL one lower", () => {
  const { r, f } = fire(lan(), { src: "PC1", dst: "10.0.20.3" });
  assert.equal(f.status, "ok");
  assert.deepEqual(route(r, f).slice(0, 5), ["PC1", "SW1", "R1", "SW1", "PC3"]);
  const atPc3 = r.events.find((e) => e.at === "PC3");
  assert.equal(atPc3.fin.ip.ttl, 254);
});

test("a trunk that does not allow the VLAN stops the packet, and the reason says so", () => {
  const net = lan({ allowed: new Set([10]) });
  assert.equal(E.check(net, "PC1", "10.0.10.254").ok, true);
  const c = E.check(net, "PC1", "10.0.20.3");
  assert.equal(c.ok, false);
});

test("cold start: ARP is broadcast in the VLAN only, tables are learned, IOS drops the first routed packet", () => {
  const net = lan({ warm: false });
  const one = fire(net, { src: "PC1", dst: "10.0.20.3" });
  const arp = one.r.events.filter((e) => e.type === "ARP");
  assert.ok(arp.some((e) => e.at === "PC2" && e.st === "drop"));
  assert.ok(!arp.some((e) => e.at === "PC3" && e.last === "SW1" && e.fin.arp.tip === "10.0.10.254"));
  assert.equal(one.f.status, "fail");
  assert.match(one.f.why, /ARP/);
  assert.equal(fire(net, { src: "PC1", dst: "10.0.20.3" }).f.status, "ok");
  assert.equal(net.nodes.get("SW1").mac.get("10|" + net.nodes.get("PC1").ifs.get("Eth1").mac), "1");
});

test("cold start between two hosts: the PC holds the packet until ARP answers", () => {
  const { f, r } = fire(lan({ warm: false }), { src: "PC1", dst: "10.0.10.2" });
  assert.equal(f.status, "ok");
  assert.ok(r.events.some((e) => e.st === "buffer"));
});

test("a cut cable and a shut port both stop the traffic; putting them back restores it", () => {
  const net = lan();
  net.cut.add("c4");
  net.converge();
  assert.equal(E.check(net, "PC1", "10.0.10.4").ok, false);
  net.cut.clear();
  net.nodes.get("SW2").ports.get("24").shut = true;
  net.converge();
  assert.equal(E.check(net, "PC1", "10.0.10.4").ok, false);
  net.nodes.get("SW2").ports.get("24").shut = false;
  net.converge();
  assert.equal(E.check(net, "PC1", "10.0.10.4").ok, true);
});

test("a cable cut while the frame is on it loses the frame", () => {
  const net = lan(),
    r = new E.Run(net),
    f = r.send({ src: "PC1", dst: "10.0.10.4" });
  r.forward();
  r.forward();
  net.cut.add("c4");
  r.drain();
  assert.equal(f.status, "fail");
  assert.match(f.why, /cable went down/);
});

test("TTL: time exceeded comes back and traceroute reads the hops off it", () => {
  const net = lan();
  const { f } = fire(net, { src: "PC1", dst: "10.0.20.3", ttl: 1 });
  assert.equal(f.answer.type, "time-exceeded");
  const t = E.traceroute(net, "PC1", "10.0.20.3");
  assert.deepEqual(t.hops.map((h) => h.ip), ["10.0.10.254", "10.0.20.3"]);
});

test("TCP: handshake then data; a closed port answers with a reset", () => {
  const net = lan();
  const ok = fire(net, { src: "PC1", dst: "10.0.20.3", app: "HTTP" });
  assert.equal(ok.f.status, "ok");
  const flags = ok.r.events.filter((e) => ["PC1", "PC3"].includes(e.at) && e.fin && e.fin.ip).map((e) => e.fin.ip.l4.flags);
  assert.deepEqual(flags, ["SYN", "SYN-ACK", "PSH-ACK", "PSH-ACK"]);
  net.nodes.get("PC3").closed.add("80");
  const no = fire(net, { src: "PC1", dst: "10.0.20.3", app: "HTTP" });
  assert.equal(no.f.status, "fail");
  assert.match(no.f.why, /refused/);
});

test("a second path between switches is blocked by spanning tree and takes over", () => {
  const sw = (id, ps) => ({ id, kind: "switch", vlans: new Set([1, 10]), ports: Object.keys(ps).map((id) => ({ id })), sw: ps });
  const net = new E.Net({
    nodes: [
      host("A", "10.0.0.1"),
      host("B", "10.0.0.2"),
      sw("S1", { 1: acc(10), 2: trunk(), 3: trunk() }),
      sw("S2", { 1: acc(10), 2: trunk(), 3: trunk() }),
    ],
    cables: [cable("a", "A:Eth1", "S1:1"), cable("b", "B:Eth1", "S2:1"), cable("x", "S1:2", "S2:2"), cable("y", "S1:3", "S2:3")],
  }).converge();
  assert.ok(net.blocked.size > 0);
  const { r, f } = fire(net, { src: "A", dst: "10.0.0.2" });
  assert.equal(f.status, "ok");
  assert.ok(r.events.length < 10);
  net.cut.add("x");
  net.converge();
  assert.equal(E.check(net, "A", "10.0.0.2").ok, true);
});

/* R1 - R2 - R3 in a triangle, R1-R3 is expensive; each has a LAN */
function ospfNet() {
  const o = (cost = 1) => ({ area: 0, cost });
  const r = (id, ifs) => ({ id, kind: "router", ports: [...new Set(ifs.map((i) => i.port))].map((id) => ({ id })), ospf: [{ vrf: "0" }], ifs: ifs.map((i) => ({ vrf: "0", ...i })) });
  return new E.Net({
    nodes: [
      host("H1", "10.1.0.1", "10.1.0.254"),
      host("H3", "10.3.0.1", "10.3.0.254"),
      r("R1", [
        { id: "a", port: "a", ip: "10.1.0.254", len: 24, ospf: o() },
        { id: "b", port: "b", ip: "1.0.12.0", len: 31, ospf: o() },
        { id: "c", port: "c", ip: "1.0.13.0", len: 31, ospf: o(100) },
      ]),
      r("R2", [
        { id: "a", port: "a", ip: "1.0.12.1", len: 31, ospf: o() },
        { id: "b", port: "b", p2p: true, ospf: o() },
      ]),
      r("R3", [
        { id: "a", port: "a", ip: "10.3.0.254", len: 24, ospf: o() },
        { id: "b", port: "b", ip: "1.0.23.1", len: 31, ospf: o() },
        { id: "c", port: "c", ip: "1.0.13.1", len: 31, ospf: o(100) },
      ]),
    ],
    cables: [cable("h1", "H1:Eth1", "R1:a"), cable("h3", "H3:Eth1", "R3:a"), cable("12", "R1:b", "R2:a"), cable("23", "R2:b", "R3:b"), cable("13", "R1:c", "R3:c")],
  }).converge();
}
test("OSPF takes the cheap path, moves when it breaks, and fills the far end of a /31", () => {
  const net = ospfNet();
  assert.equal(net.nodes.get("R2").ifs.get("b").ip, "1.0.23.0");
  assert.deepEqual(E.traceroute(net, "H1", "10.3.0.1").hops.map((h) => h.ip), ["10.1.0.254", "1.0.12.1", "1.0.23.1", "10.3.0.1"]);
  net.cut.add("23");
  net.converge();
  assert.deepEqual(E.traceroute(net, "H1", "10.3.0.1").hops.map((h) => h.ip), ["10.1.0.254", "1.0.13.1", "10.3.0.1"]);
  assert.equal(net.nodes.get("R1").rib.get("0").find((r) => r.net === "10.3.0.0").metric, 101);
});

/* two SD-WAN edges over two underlay switches, a firewall in front of one LAN */
function sdwan() {
  const edge = (id, site, m, p, lan, extra) => ({
    id,
    kind: "router",
    ports: ["g0", "g1", "g3"].map((id) => ({ id })),
    ifs: [
      { id: "g0", port: "g0", vrf: "0", ip: m, len: 31 },
      { id: "g1", port: "g1", vrf: "0", ip: p, len: 31 },
      { id: "g3", port: "g3", vrf: "1", ...lan },
    ],
    routes: [
      { vrf: "0", net: "0.0.0.0", len: 0, via: E.peer31(m) },
      { vrf: "0", net: "0.0.0.0", len: 0, via: E.peer31(p) },
    ],
    omp: { site, vrfs: ["1"], tlocs: [{ color: "mpls", iface: "g0", pref: 0 }, { color: "private1", iface: "g1", pref: 1 }] },
    ...extra,
  });
  const core = (id, a, b, x) => ({
    id,
    kind: "switch",
    vlans: new Set([1]),
    ports: ["1", "2", "9"].map((id) => ({ id })),
    sw: { 1: { mode: "routed" }, 2: { mode: "routed" }, 9: { mode: "routed" } },
    ospf: [{ vrf: "0" }],
    ifs: [
      { id: "1", port: "1", vrf: "0", ip: a, len: 31, ospf: {} },
      { id: "2", port: "2", vrf: "0", ip: b, len: 31, ospf: {} },
      { id: "9", port: "9", vrf: "0", ip: x, len: 31, ospf: {} },
    ],
  });
  return new E.Net({
    nodes: [
      host("PC", "10.1.0.1", "10.1.0.254"),
      host("SRV", "10.2.0.1", "10.2.0.254"),
      edge("CE1", "A", "100.0.0.1", "100.0.1.1", { ip: "10.1.0.254", len: 24 }),
      edge("CE2", "B", "100.0.0.3", "100.0.1.3", { ip: "9.9.9.0", len: 31, ospf: {} }, { ospf: [{ vrf: "1", redistribute: ["omp"] }] }),
      core("M", "100.0.0.0", "100.0.0.2", "100.9.0.0"),
      core("P", "100.0.1.0", "100.0.1.2", "100.9.0.1"),
      {
        id: "FW",
        kind: "fw",
        ports: [{ id: "1" }, { id: "2" }],
        ospf: [{ vrf: "SERVICE" }],
        ifs: [
          { id: "out", port: "1", vrf: "SERVICE", ip: "9.9.9.1", len: 31, ospf: {} },
          { id: "in", port: "2", vrf: "SERVICE", ip: "10.2.0.254", len: 24, ospf: { passive: true }, vlan: 100 },
        ],
      },
    ],
    cables: [
      cable("pc", "PC:Eth1", "CE1:g3"),
      cable("m1", "CE1:g0", "M:1"),
      cable("p1", "CE1:g1", "P:1"),
      cable("m2", "CE2:g0", "M:2"),
      cable("p2", "CE2:g1", "P:2"),
      cable("dci", "M:9", "P:9"),
      cable("fw", "CE2:g3", "FW:1"),
      cable("srv", "FW:2", "SRV:Eth1"),
    ],
  }).converge();
}
test("overlay: OMP route, IPsec on mpls, firewall session on the way back", () => {
  const net = sdwan();
  const { r, f } = fire(net, { src: "PC", dst: "10.2.0.1" });
  assert.equal(f.status, "ok", f.why);
  assert.deepEqual(route(r, f), ["PC", "CE1", "M", "CE2", "FW", "SRV", "FW", "CE2", "M", "CE1", "PC"]);
  assert.equal(r.events.find((e) => e.at === "M").type, "IPsec");
  assert.ok(r.events.filter((e) => e.at === "FW")[1].policy.session);
});
test("overlay: mpls down moves the tunnel to private1, both down stops it", () => {
  const net = sdwan();
  net.cut.add("m1");
  net.converge();
  assert.equal(net.tunnel(net.nodes.get("CE1"), net.nodes.get("CE2")).src.color, "private1");
  assert.equal(E.check(net, "PC", "10.2.0.1").ok, true);
  net.cut.add("p1");
  net.converge();
  const c = E.check(net, "PC", "10.2.0.1");
  assert.equal(c.ok, false);
  assert.match(c.why, /No route/);
});
test("firewall rules are read in order, and an implicit deny is reported", () => {
  const net = sdwan();
  const fw = net.nodes.get("FW");
  fw.policy = { def: "deny", rules: [{ id: 1, src: "10.1.0.0/24", dst: "any", svc: "HTTPS", action: "permit" }, { id: 2, src: "any", dst: "10.2.0.1", svc: "PING", action: "deny" }] };
  assert.equal(E.check(net, "PC", "10.2.0.1", "HTTPS").ok, true);
  assert.match(E.check(net, "PC", "10.2.0.1", "PING").why, /policy 2 denies/);
  assert.match(E.check(net, "PC", "10.2.0.1", "RDP").why, /implicit deny/);
});
test("HA pair: the standby takes over with the same addresses", () => {
  const fw = (id, primary, peer) => ({
    id,
    kind: "fw",
    macKey: "ha",
    ha: { primary, peer },
    ports: [{ id: "1" }, { id: "2" }],
    ifs: [
      { id: "a", port: "1", vrf: "S", ip: "10.1.0.254", len: 24 },
      { id: "b", port: "2", vrf: "S", ip: "10.2.0.254", len: 24 },
    ],
  });
  const net = new E.Net({
    nodes: [
      host("A", "10.1.0.1", "10.1.0.254"),
      host("B", "10.2.0.1", "10.2.0.254"),
      { id: "S", kind: "switch", vlans: new Set([1, 10, 20]), ports: ["1", "2", "3", "4", "5", "6"].map((id) => ({ id })), sw: { 1: acc(10), 2: acc(20), 3: acc(10), 4: acc(20), 5: acc(10), 6: acc(20) } },
      fw("FW1", true, "FW2"),
      fw("FW2", false, "FW1"),
    ],
    cables: [cable("1", "A:Eth1", "S:1"), cable("2", "B:Eth1", "S:2"), cable("3", "FW1:1", "S:3"), cable("4", "FW1:2", "S:4"), cable("5", "FW2:1", "S:5"), cable("6", "FW2:2", "S:6")],
  }).converge();
  assert.ok(route(...Object.values(fire(net, { src: "A", dst: "10.2.0.1" }))).includes("FW1"));
  net.downNodes.add("FW1");
  net.converge();
  const x = fire(net, { src: "A", dst: "10.2.0.1" });
  assert.equal(x.f.status, "ok");
  assert.ok(route(x.r, x.f).includes("FW2"));
});
