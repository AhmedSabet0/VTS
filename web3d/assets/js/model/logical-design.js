/* Logical design from the SD-WAN LLD: VPNs, OSPF, addressing */
"use strict";

/* ---------------------------------------------------------------- logical design (SD-WAN Logical LLD, LLD-NET-01 rev 0.1) */
const VC = PLAIN
  ? {
      vpn0: 0xd9a400,
      vpn1: 0x3c9d4e,
      vpn500: 0x7d5fc7,
      transport: 0xe07b5f,
      service: 0xb02a3a,
      ospf: 0x0f7c8a,
      l2: 0x6b7c8f,
    }
  : {
      vpn0: 0xffd966,
      vpn1: 0x7ed68a,
      vpn500: 0xb59cff,
      transport: 0xffa08e,
      service: 0xd9485f,
      ospf: 0x2fe0d0,
      l2: 0x8fb4e8,
    };
const DCI = {
  "DC-ISMAILIA~DC-PORTSAID": "100.64.100.0/31",
  "DC-ISMAILIA~DC-SUEZ": "100.64.100.2/31",
  "DC-PORTSAID~DC-SUEZ": "100.64.100.4/31",
};
const LS = (cat, n, m, p, gw, mg, dup) => ({
  cat,
  lo0: "100.126.0." + n,
  mpls: (cat === "A" ? "100.64.99." : "100.64.97.") + m + "/31",
  p1: (cat === "A" ? "100.64.98." : "100.64.96.") + p + "/31",
  gw,
  mgmt: "100.125.0." + mg + "/29",
  dup,
});
const LSITE = {
  "BR-RAS-ELESH": LS("A", 1, 1, 1, [[".102", "10.1.113.254/24"]], 81, "DC-ISMAILIA01-CE01"),
  "BR-FERDAN01": LS("A", 2, 3, 3, [[".102", "10.1.109.254/24"]], 89, "DC-ISMAILIA01-CE02"),
  "BR-KANTARA01": LS("A", 3, 5, 5, [[".102", "10.1.108.254/24"]], 97),
  "BR-KAP": LS(
    "A",
    4,
    7,
    7,
    [[".102", "10.1.104.254/24"]],
    105,
    "DC-PORTSAID01-CE01 and DC-SUEZ01-CE01"
  ),
  "BR-BALLAH": LS("A", 5, 9, 9, [[".102", "10.1.105.254/24"]], 113),
  "BR-PORT-FOUAD": LS("A", 6, 11, 11, [[".102", "10.1.111.254/24"]], 121),
  "BR-KOBA": LS("A", 7, 13, 13, [[".102", "10.1.112.254/24"]], 129),
  "BR-IRSAL": LS(
    "A",
    8,
    15,
    15,
    [
      [".102", "10.1.114.254/24"],
      [".400", "10.10.130.254/24"],
    ],
    137
  ),
  "BR-MARINA": LS(
    "A",
    9,
    17,
    17,
    [
      [".101", "10.1.4.254/24"],
      [".201", "10.2.4.254/24"],
    ],
    145
  ),
  "CC-ISMAILIA": LS(
    "A",
    10,
    19,
    19,
    [
      [".101", "10.1.6.254/24"],
      [".201", "10.2.6.254/24"],
      [".301", "10.3.4.254/24"],
    ],
    153
  ),
  "BR-TOSSON": LS(
    "B",
    11,
    1,
    1,
    [
      [".102", "10.1.103.254/24"],
      [".400", "10.10.120.254/24"],
    ],
    25
  ),
  "BR-SHALOFA": LS("B", 12, 3, 3, [[".102", "10.1.107.254/24"]], 33),
  "BR-GENIVA": LS("B", 13, 5, 5, [[".102", "10.1.102.254/24"]], 41),
  "BR-SOUTH-SHALOFA": LS("B", 14, 7, 7, [[".102", "10.1.106.254/24"]], 49),
  "BR-SOUTH-GENIVA": LS("B", 15, 9, 9, [[".102", "10.1.101.254/24"]], 57),
  "BR-FANARA": LS("B", 16, 11, 11, [[".102", "10.1.110.254/24"]], 65),
  "BR-PORT-TAWFIK": LS("B", 17, 13, 13, [[".102", "10.1.115.254/24"]], 73),
};
const peer31 = (a) => a.replace(/(\d+)\/31$/, (m, x) => x - 1 + "/31").replace("/31", "");
const LDC = {
  "DC-ISMAILIA01-CE01": [
    [
      "vpn0",
      "VPN 0",
      "Transport, builds the IPsec tunnels",
      [
        ["Gi0/0/0.4", "100.64.12.6/31", "VLAN 4 to FW TRANSPORT .7"],
        ["Gi0/0/0.5", "100.64.12.8/31", "VLAN 5 to FW TRANSPORT .9"],
        ["Routing", "2 static defaults (ECMP)", ""],
      ],
    ],
    [
      "vpn1",
      "VPN 1",
      "Users and servers",
      [
        ["Gi0/0/1.8", "100.64.12.14/31", "to FW SERVICE, OSPF 1 cost 1 (preferred edge)"],
        ["Gi0/0/2.20", "100.64.75.1/29", "to DC FW 100.64.75.3, GOV / Terminal 6"],
        ["Lo0", "100.126.0.1", "PIM RP candidate, priority 10"],
        ["Static", "10.1.5.0/24, 10.3.3.0/24", "via 100.64.75.3, track 1 (IP SLA every 5 s)"],
      ],
    ],
    [
      "vpn500",
      "VPN 500",
      "Device management",
      [
        ["Gi0/0/3", "100.125.1.3/31", "to U-SW Gi1/0/3, OSPF 500 cost 1"],
        ["Gi0/0/2.99", "100.125.0.1/29", "A-SW VLAN 99, switch SVI .3"],
      ],
    ],
  ],
  "DC-ISMAILIA01-CE02": [
    [
      "vpn0",
      "VPN 0",
      "Transport, builds the IPsec tunnels",
      [
        ["Gi0/0/0.6", "100.64.12.10/31", "VLAN 6 to FW TRANSPORT .11"],
        ["Gi0/0/0.7", "100.64.12.12/31", "VLAN 7 to FW TRANSPORT .13"],
        ["Routing", "2 static defaults (ECMP)", ""],
      ],
    ],
    [
      "vpn1",
      "VPN 1",
      "Users and servers",
      [
        ["Gi0/0/1.9", "100.64.12.16/31", "to FW SERVICE, OSPF 1 cost 100 (standby)"],
        ["Gi0/0/2.20", "100.64.75.2/29", "to DC FW 100.64.75.3, GOV / Terminal 6"],
        ["Lo0", "100.126.0.2", "PIM RP candidate, priority 20"],
        ["Static", "10.1.5.0/24, 10.3.3.0/24", "via 100.64.75.3, track 1"],
      ],
    ],
    [
      "vpn500",
      "VPN 500",
      "Device management",
      [
        ["Gi0/0/3", "100.125.1.1/31", "to U-SW Gi2/0/3, OSPF 500 cost 100"],
        ["Gi0/0/2.99", "100.125.0.2/29", "A-SW VLAN 99"],
      ],
    ],
  ],
  "DC-PORTSAID01-CE01": [
    [
      "vpn0",
      "VPN 0",
      "Transport, builds the IPsec tunnels",
      [
        ["Gi0/0/0.4", "100.64.13.6/31", "VLAN 4 to FW TRANSPORT .7"],
        ["Gi0/0/0.5", "100.64.13.8/31", "VLAN 5 to FW TRANSPORT .9"],
        ["Routing", "2 static defaults (ECMP)", ""],
      ],
    ],
    [
      "vpn1",
      "VPN 1",
      "Users and servers",
      [
        ["Gi0/0/1.8", "100.64.13.10/31", "to FW SERVICE, OSPF 1"],
        ["Lo0", "100.126.0.4", "PIM RP candidate, priority 30"],
      ],
    ],
    [
      "vpn500",
      "VPN 500",
      "Device management",
      [
        ["Gi0/0/3", "100.125.1.4/31", "to U-SW, OSPF 500 cost 100"],
        ["Gi0/0/2.99", "100.125.0.9/29", "A-SW VLAN 99"],
      ],
    ],
  ],
  "DC-SUEZ01-CE01": [
    [
      "vpn0",
      "VPN 0",
      "Transport, builds the IPsec tunnels",
      [
        ["Gi0/0/0.4", "100.64.14.6/31", "VLAN 4 to FW TRANSPORT .7"],
        ["Gi0/0/0.5", "100.64.14.8/31", "VLAN 5 to FW TRANSPORT .9"],
        ["Routing", "2 static defaults (ECMP)", ""],
      ],
    ],
    [
      "vpn1",
      "VPN 1",
      "Users and servers",
      [
        ["Gi0/0/1.8", "100.64.14.10/31", "to FW SERVICE, OSPF 1"],
        ["Lo0", "100.126.0.4", "PIM RP candidate, priority 40"],
      ],
    ],
    [
      "vpn500",
      "VPN 500",
      "Device management",
      [
        ["Gi0/0/3", "100.125.1.6/31", "to U-SW, OSPF 500 cost 300"],
        ["Gi0/0/2.99", "100.125.0.17/29", "A-SW VLAN 99"],
      ],
    ],
  ],
};
const LFW = {
  "DC-ISMAILIA": [
    [
      "transport",
      "VDOM TRANSPORT",
      "Carries the encrypted tunnels only",
      [
        ["VLAN 2 (Po2)", "100.64.12.2/31", "to U-SW. VLAN 3 (.4/31) is shut"],
        ["VLAN 4, 5", "to CE01 VPN 0", ".7 and .9"],
        ["VLAN 6, 7", "to CE02 VPN 0", ".11 and .13"],
        ["VLAN 10-12", "100.64.10.0/27", "controllers, gateway expected here (verify)"],
      ],
    ],
    [
      "service",
      "VDOM SERVICE",
      "Policy and default gateway for servers",
      [
        ["VLAN 8", "to CE01 VPN 1", "OSPF 1, cost 1"],
        ["VLAN 9", "to CE02 VPN 1", "OSPF 1, cost 100"],
        ["Server VLANs", "100, 200, 300, 400", "gateway for every server VLAN"],
        ["VLAN 20", "100.64.75.3", "GOV and Terminal 6 (primary path)"],
      ],
    ],
  ],
  "DC-PORTSAID": [
    [
      "transport",
      "VDOM TRANSPORT",
      "Carries the encrypted tunnels only",
      [
        ["VLAN 2 (Po2)", "100.64.13.2/31", "to U-SW"],
        ["VLAN 4, 5", "to CE01 VPN 0", ".7 and .9"],
        ["VLAN 10-12", "100.64.11.0/27", "DR controllers (verify)"],
      ],
    ],
    [
      "service",
      "VDOM SERVICE",
      "Policy and default gateway for servers",
      [
        ["VLAN 8", "to CE01 VPN 1", "OSPF 1"],
        ["Server VLANs", "100, 101, 200, 201, 300", "gateway for every server VLAN"],
      ],
    ],
  ],
  "DC-SUEZ": [
    [
      "transport",
      "VDOM TRANSPORT",
      "Carries the encrypted tunnels only",
      [
        ["VLAN 2 (Po2)", "100.64.14.2/31", "to U-SW"],
        ["VLAN 4, 5", "to CE01 VPN 0", ".7 and .9"],
      ],
    ],
    [
      "service",
      "VDOM SERVICE",
      "Policy and default gateway for servers",
      [
        ["VLAN 8", "to CE01 VPN 1", "OSPF 1"],
        ["Server VLANs", "100, 101, 200, 201", "gateway for every server VLAN"],
      ],
    ],
  ],
  "CC-ISMAILIA": [
    [
      "service",
      "GOV / Terminal 6 backup",
      "VDOM layout not captured yet",
      [
        ["VLAN 21", "100.64.75.10", "to CC CE Gi0/0/2.21 (100.64.75.9/30)"],
        ["Role", "Backup path", "used when the Ismailia DC firewall path is down"],
      ],
    ],
  ],
};
/* What each FortiGate holds in layer 3, per virtual domain, as VLAN -> address. The tables above
   say it in words for the reader; the packet simulator needs it as data. Server gateways are not
   listed: they come from the gateway column of the IP list. */
const FWL3 = {
  "DC-ISMAILIA": {
    TRANSPORT: { 2: "100.64.12.3/31", 4: "100.64.12.7/31", 5: "100.64.12.9/31", 6: "100.64.12.11/31", 7: "100.64.12.13/31" },
    SERVICE: { 8: "100.64.12.15/31", 9: "100.64.12.17/31", 20: "100.64.75.3/29" },
  },
  "DC-PORTSAID": {
    TRANSPORT: { 2: "100.64.13.3/31", 4: "100.64.13.7/31", 5: "100.64.13.9/31" },
    SERVICE: { 8: "100.64.13.11/31" },
  },
  "DC-SUEZ": {
    TRANSPORT: { 2: "100.64.14.3/31", 4: "100.64.14.7/31", 5: "100.64.14.9/31" },
    SERVICE: { 8: "100.64.14.11/31" },
  },
  "CC-ISMAILIA": { SERVICE: { 21: "100.64.75.10/30" } },
};
/* OSPF cost on the firewall side: VLAN 9 to CE02 is the standby path (LLD) */
const FW_COST = { "DC-ISMAILIA": { 9: 100 } };
/* the low address of each inter-DC /31 is on the first DC named */
const DCI_LOW = { "DC-ISMAILIA~DC-PORTSAID": "DC-ISMAILIA", "DC-ISMAILIA~DC-SUEZ": "DC-ISMAILIA", "DC-PORTSAID~DC-SUEZ": "DC-SUEZ" };
const LUSW = {
  "DC-ISMAILIA": [
    ["Lo99", "100.127.0.1", ""],
    ["DCI to Port Said", "100.64.100.0/31", ""],
    ["DCI to Suez", "100.64.100.2/31", ""],
    ["VLAN 2 (Po2)", "100.64.12.2/31", "to FW TRANSPORT"],
    ["Site block", "100.64.99.0/27", "Cat A, Marina, CC on mpls"],
    ["Site block", "100.64.97.0/28", "Cat B on mpls"],
    ["VLAN 9", "100.65.0.0/29", "ESXi and controller management (VPN 512)"],
    ["Gi1/0/3", "100.125.1.2/31", "to CE01 VPN 500, OSPF cost 1"],
    ["Gi2/0/3", "100.125.1.0/31", "to CE02 VPN 500, OSPF cost 100"],
  ],
  "DC-PORTSAID": [
    ["Lo99", "100.127.0.2", ""],
    ["DCI to Ismailia", "100.64.100.0/31", ""],
    ["DCI to Suez", "100.64.100.4/31", ""],
    ["VLAN 2 (Po2)", "100.64.13.2/31", "to FW TRANSPORT"],
    ["Site block", "100.64.98.0/27", "Cat A, Marina, CC on private1"],
    ["VLAN 9", "100.65.0.8/29", "ESXi and controller management"],
    ["Gi1/0/3", "100.125.1.5/31", "to CE01 VPN 500, OSPF cost 100"],
  ],
  "DC-SUEZ": [
    ["Lo99", "100.127.0.3", ""],
    ["DCI to Ismailia", "100.64.100.2/31", ""],
    ["DCI to Port Said", "100.64.100.4/31", ""],
    ["VLAN 2 (Po2)", "100.64.14.2/31", "to FW TRANSPORT"],
    ["Site block", "100.64.96.0/28", "Cat B on private1"],
    ["Gi1/0/3", "100.125.1.7/31", "to CE01 VPN 500, OSPF cost 300"],
  ],
};
const LDCINFO = {
  "DC-ISMAILIA": [
    ["Role", "Primary DC, primary controllers"],
    ["WAN edges", "2 (CE01 preferred, OSPF cost 1 against 100)"],
    ["Service VLANs", "100, 200, 300, 400"],
    ["MGMT VLAN 99", "100.125.0.0/29"],
    ["Controllers", "vManage (primary), vSmart, vBond 100.64.10.4"],
  ],
  "DC-PORTSAID": [
    ["Role", "DC, DR controllers"],
    ["WAN edges", "1"],
    ["Service VLANs", "100, 101, 200, 201, 300"],
    ["MGMT VLAN 99", "100.125.0.8/29"],
    ["Controllers", "vManage (DR), vSmart, vBond 100.64.11.4"],
  ],
  "DC-SUEZ": [
    ["Role", "DC, no controllers"],
    ["WAN edges", "1"],
    ["Service VLANs", "100, 101, 200, 201"],
    ["MGMT VLAN 99", "100.125.0.16/29"],
  ],
};
const CASC = `<div class="sec"><h4>Routing to GOV and Terminal 6</h4><p class="lead">No WAN edge here. The prefixes 10.1.5.0/24 and 10.3.3.0/24 are static routes in VPN 1 on three edges, and OMP carries them to every site.</p>
  <div class="vpn" style="--vc:${css(VC.vpn1)};margin-top:8px"><table class="nw"><tr><td>ISM CE01, CE02</td><td>100.64.75.3</td><td>DC firewall, VLAN 20, tracked by IP SLA (primary)</td></tr><tr><td>CC CE01</td><td>100.64.75.10</td><td>CC firewall, VLAN 21, not tracked (backup)</td></tr></table></div></div>`;
const FLOWS = [
  {
    t: "Site user to an Ismailia DC server",
    d: "The normal path: Ballah over the mpls color.",
    mode: "logical",
    after:
      "Return traffic also leaves through CE01 because of the OSPF cost, so both directions pass the same firewall.",
    hops: [
      ["BR-BALLAH-SW01", "L2", "access VLAN 102 → Gi1 trunk", "host 10.1.105.x/24"],
      ["BR-BALLAH-CE01", "VPN 1", "Gi0/0/3.102 → OMP route", "gateway 10.1.105.254, encapsulate"],
      ["BR-BALLAH-CE01", "VPN 0", "Gi0/0/0 100.64.99.9 (mpls)", "IPsec to the ISM CE01 TLOC"],
      ["DC-ISMAILIA01-U-SW01", "OSPF 1", "site port → Po2 VLAN 2", ""],
      ["DC-ISMAILIA01-FW01", "VDOM TRANSPORT", "VLAN 2 → VLAN 4", "ESP transit, must permit IPsec"],
      ["DC-ISMAILIA01-CE01", "VPN 0 → VPN 1", "Gi0/0/0.4 → Gi0/0/1.8", "decapsulate, OSPF cost 1"],
      ["DC-ISMAILIA01-FW01", "VDOM SERVICE", "VLAN 8 → server VLAN", "policy, default gateway"],
      ["DC-ISMAILIA01-A-SW01", "L2", "Po1 → access VLAN 100", "server"],
    ],
  },
  {
    t: "Same flow with the mpls side down",
    d: "BFD takes the mpls tunnels down and the site uses private1 through Port Said.",
    mode: "logical",
    after: "From CE01 the packet continues through FW SERVICE to the server, as in the first flow.",
    hops: [
      ["BR-BALLAH-CE01", "VPN 1 → VPN 0", "BFD on mpls tunnels down", "use the private1 TLOC"],
      ["BR-BALLAH-CE01", "VPN 0", "Gi0/0/1 100.64.98.9", "IPsec to the ISM CE01 private1 TLOC"],
      ["DC-PORTSAID01-U-SW01", "OSPF 1", "site port → DCI", "100.64.100.0/31"],
      ["DC-ISMAILIA01-U-SW01", "OSPF 1", "DCI → Po2 VLAN 2", ""],
      ["DC-ISMAILIA01-FW01", "VDOM TRANSPORT", "VLAN 2 → VLAN 5", ""],
      ["DC-ISMAILIA01-CE01", "VPN 1", "→ FW SERVICE → server", ""],
      ["DC-ISMAILIA01-FW01", "VDOM SERVICE", "VLAN 8 → server VLAN", ""],
      ["DC-ISMAILIA01-A-SW01", "L2", "Po1 → access VLAN 100", "server"],
    ],
  },
  {
    t: "Site to site",
    d: "Ballah to Tosson.",
    mode: "logical",
    after:
      "With no centralized control policy the tunnel is direct and does not pass a DC firewall.",
    hops: [
      ["BR-BALLAH-CE01", "VPN 1 → VPN 0", "OMP route to 10.1.103.0/24", ""],
      ["DC-ISMAILIA01-U-SW01", "OSPF 1", "Ballah port → Tosson port", "underlay only, no firewall"],
      ["BR-TOSSON-CE01", "VPN 0 → VPN 1", "Gi0/0/0 → Gi0/0/3.102", "gateway 10.1.103.254"],
      ["BR-TOSSON-SW01", "L2", "Gi1 trunk → access VLAN 102", "host 10.1.103.x/24"],
    ],
  },
  {
    t: "Management to a site switch",
    d: "How the NMS reaches a branch switch through VPN 500.",
    mode: "logical",
    after: "",
    hops: [
      [
        "vManage · Ismailia",
        "VPN 512",
        "VLAN 9 100.65.0.0/29",
        "NMS / ESXi, gateway is the U-SW SVI",
      ],
      ["DC-ISMAILIA01-U-SW01", "OSPF 1", "→ Gi1/0/3", "route learned from CE VPN 500"],
      ["DC-ISMAILIA01-CE01", "VPN 500", "Gi0/0/3 → OMP", "OSPF 500, redistribute omp"],
      ["BR-BALLAH-CE01", "VPN 500", "→ Gi0/0/3.99", "100.125.0.113/29"],
      ["BR-BALLAH-SW01", "L2", "VLAN 99 SVI", "default gateway is the CE .99"],
    ],
  },
  {
    t: "Edge to controllers",
    d: "How a site edge joins the overlay.",
    mode: "logical",
    after: "After vBond, the edge opens OMP to both vSmarts and NETCONF to vManage.",
    hops: [
      ["BR-BALLAH-CE01", "VPN 0", "each TLOC", "DTLS / TLS to vBond 100.64.10.4 and 100.64.11.4"],
      ["DC-ISMAILIA01-U-SW01", "OSPF 1", "→ Po2 VLAN 2", ""],
      ["DC-ISMAILIA01-FW01", "VDOM TRANSPORT", "→ controller VLAN 10-12", "gateway (verify)"],
      ["vBond · Ismailia", "VPN 0", "authenticate the edge", ""],
      ["vSmart · Ismailia", "VPN 0", "OMP", "routes, TLOCs, policy"],
    ],
  },
  {
    t: "Site to GOV / Terminal 6",
    d: "Cascaded sites behind the Ismailia DC firewall.",
    mode: "logical",
    after: "Backup: CC CE01 → CC firewall 100.64.75.10.",
    hops: [
      ["BR-BALLAH-CE01", "VPN 1", "OMP: 10.1.5.0/24, 10.3.3.0/24", "learned from three edges"],
      ["DC-ISMAILIA01-CE01", "VPN 1", "→ Gi0/0/2.20", "static, track 1"],
      ["DC-ISMAILIA01-FW01", "VDOM SERVICE", "VLAN 20 100.64.75.3 → GOV / T6", "primary"],
      [
        "BR-GOV-A-SW01",
        "L2",
        "trunk VLAN 100, 301",
        "GOV users. Terminal 6 leaves the same firewall on SHDSL",
      ],
    ],
  },
];
const vblock = ([c, t, sub, rows]) =>
  `<div class="vpn" style="--vc:${css(VC[c])}"><h5>${esc(t)}<span>${esc(sub)}</span></h5><table>${rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2] || "")}</td></tr>`).join("")}</table></div>`;
function logicalBlocks(d) {
  const k = d.site.key,
    L = LSITE[k];
  if (LDC[d.name]) return LDC[d.name];
  if (d.kind === "router" || (d.ghost && /-CE\d/.test(d.name))) {
    if (!L) return [];
    const dc2 = L.cat === "A" ? "Port Said" : "Suez",
      v1 = L.gw.map((g) => ["Gi0/0/3" + g[0], g[1], "default gateway"]);
    if (k === "CC-ISMAILIA")
      v1.push(
        ["Gi0/0/2.21", "100.64.75.9/30", "to CC firewall 100.64.75.10"],
        ["Static", "10.1.5.0/24, 10.3.3.0/24", "via 100.64.75.10, GOV / Terminal 6 backup, not tracked"]
      );
    v1.push(["Lo0", L.lo0, "VPN 1 loopback"]);
    return [
      [
        "vpn0",
        "VPN 0",
        "Transport, builds the IPsec tunnels",
        [
          ["Gi0/0/0 · mpls", L.mpls, "Ismailia U-SW is " + peer31(L.mpls)],
          ["Gi0/0/1 · private1", L.p1, dc2 + " U-SW is " + peer31(L.p1)],
          ["Routing", "2 static defaults (ECMP)", "no routing protocol at the site"],
        ],
      ],
      ["vpn1", "VPN 1", "Users and servers", v1],
      [
        "vpn500",
        "VPN 500",
        "Device management",
        [["Gi0/0/3.99", L.mgmt, "the switch SVI is this address + 2"]],
      ],
    ];
  }
  if (d.kind === "fw") return LFW[k] || [];
  if (d.kind === "usw")
    return [["ospf", "Underlay", "OSPF 1 area 0, network 100.64.0.0/10", LUSW[k] || []]];
  if (d.kind === "asw") {
    if (LDCINFO[k])
      return [
        [
          "l2",
          "Layer 2 service side",
          "no SVIs for user or server VLANs",
          [
            ["Gateway", "FW SERVICE VDOM", "for every server VLAN"],
            [
              "Service VLANs",
              (LDCINFO[k].find((x) => x[0] === "Service VLANs") || [])[1] || "",
              "",
            ],
            [
              "VLAN 99",
              (LDCINFO[k].find((x) => x[0] === "MGMT VLAN 99") || [])[1] || "",
              "management SVI",
            ],
            ["Po1", "LACP trunk", "to the firewall pair"],
          ],
        ],
      ];
    if (k === "BR-GOV")
      return [
        [
          "l2",
          "Layer 2 only",
          "cascaded site, no WAN edge",
          [
            ["User VLANs", "100, 301", ""],
            ["VLAN 99", "100.125.0.4/29", "inside the Ismailia DC MGMT subnet"],
          ],
        ],
      ];
    if (L)
      return [
        [
          "l2",
          "Layer 2 only",
          "one 802.1Q trunk to the CE",
          [
            [
              "User VLANs",
              L.gw.map((g) => g[0].slice(1)).join(", "),
              "into VPN 1, gateway is the CE",
            ],
            ["VLAN 99", "SVI = CE .99 + 2", "into VPN 500, default gateway is the CE"],
          ],
        ],
      ];
  }
  if (d.kind === "ctrl")
    return [
      [
        "vpn0",
        d.ctrl,
        d.city + (d.role2 && d.ctrl === "vManage" ? ", " + d.role2 : ""),
        d.ctrl === "vBond"
          ? [
              ["Address", d.role2, "every edge resolves VBONDLIST to both vBonds"],
              ["Job", "Authenticates edges", "first contact over DTLS / TLS from each TLOC"],
            ]
          : d.ctrl === "vSmart"
            ? [
                ["Job", "OMP route reflector", "routes, TLOCs and policy to every edge"],
                ["Peers", "every edge", "from both vSmarts"],
              ]
            : [
                ["Job", "Configuration and monitoring", "NETCONF to the edges after they join"],
                ["Role", d.role2 === "DR" ? "Disaster recovery" : "Primary", ""],
              ],
      ],
      [
        "vpn500",
        "Placement",
        "VMs on the SD-WAN ESXi host",
        [
          ["VPN 0", "VLAN 10-12", d.city === "Ismailia" ? "100.64.10.0/27" : "100.64.11.0/27"],
          ["VPN 512", "VLAN 9", d.city === "Ismailia" ? "100.65.0.0/29" : "100.65.0.8/29"],
        ],
      ],
    ];
  return [];
}
function logicalHtml(d) {
  const b = logicalBlocks(d);
  let h = "";
  if (d.kind === "ext")
    h +=
      `<div class="sec"><h4>What this is</h4><p class="lead">Terminal 6 is an external system. It is not a device of this network and nothing behind it is drawn. It comes in over SHDSL links that land directly on firewall ports: the primary on the Ismailia DC firewall and the backup on the Control Center firewall.</p></div>` +
      CASC;
  if (d.site.key === "BR-GOV") h += CASC;
  if (b.length)
    h += `<div class="sec"><h4>${d.kind === "fw" ? "Virtual domains" : d.kind === "router" || d.ghost ? "Routing instances" : "Logical role"}</h4>${b.map(vblock).join("")}</div>`;
  return h;
}
function siteLogicalHtml(s) {
  const L = LSITE[s.key],
    D = LDCINFO[s.key];
  let kv = null;
  if (D) kv = D;
  else if (L)
    kv = [
      [
        "Category",
        s.key === "CC-ISMAILIA" || s.key === "BR-MARINA" ? "Built as Cat A" : "Cat " + L.cat,
      ],
      ["Transports", "mpls to Ismailia · private1 to " + (L.cat === "A" ? "Port Said" : "Suez")],
      ["mpls /31", L.mpls],
      ["private1 /31", L.p1],
      ["VPN 1 gateways", L.gw.map((g) => g[0] + " " + g[1]).join(" · ")],
      ["Loopback0", L.lo0],
      ["VPN 500", L.mgmt],
    ];
  let h = kv
    ? `<div class="sec"><h4>Logical design</h4><dl class="kv">${kv.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join("")}</dl></div>`
    : "";
  if (s.key === "X-T6" || s.key === "BR-GOV") h += CASC;
  return h;
}
