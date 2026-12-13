/* Sites, device kinds and the devices from the port mapping */
"use strict";

/* ---------------------------------------------------------------- model */
const KIND = {
  router: { label: "SD-WAN router (CE)", color: 0x4fd8ff, tier: 4 },
  usw: { label: "Underlay switch", color: 0x2fe0d0, tier: 3 },
  fw: { label: "Firewall", color: 0xff6b5e, tier: 2 },
  asw: { label: "Access switch", color: 0x6ea8ff, tier: 1 },
  ghost: { label: "Not documented yet", color: 0x60789a, tier: 1 },
  ext: { label: "External system, not part of this network", color: 0xb9a48f, tier: 1 },
  ctrl: { label: "SD-WAN controller (VM on ESXi)", color: 0xf4f8ff, tier: 6 },
};
if (PLAIN)
  (Object.assign(KIND.router, { color: 0x1f6fb2 }),
    Object.assign(KIND.usw, { color: 0x0f7c8a }),
    Object.assign(KIND.fw, { color: 0xc0392b }),
    Object.assign(KIND.asw, { color: 0x3b6ea8 }),
    Object.assign(KIND.ghost, { color: 0x9aa5b1 }),
    Object.assign(KIND.ctrl, { color: 0x555f6b }),
    Object.assign(KIND.ext, { color: 0x8a7460 }));
const shortName = (d) => d.name.replace(/^(DC|CC|BR)-/, "");
const kindOf = (n) =>
  /-CE\d/.test(n) ? "router" : /-FW\d/.test(n) ? "fw" : /-U-SW/.test(n) ? "usw" : "asw";
const ROLE_COL = PLAIN
  ? [
      [/CCTV/i, 0xc2577a],
      [/Veeam/i, 0xc99a1e],
      [/TEST/i, 0x6f9a2c],
      [/^INF/i, 0x4a78c2],
      [/SD-WAN|ESXi/i, 0x1c8fb8],
      [/VTS/i, 0x0f7c8a],
    ]
  : [
      [/CCTV/i, 0xff7ac3],
      [/Veeam/i, 0xffd166],
      [/TEST/i, 0xb0ff6b],
      [/^INF/i, 0x7aa8ff],
      [/SD-WAN|ESXi/i, 0x4fd8ff],
      [/VTS/i, 0x2fe0d0],
    ];
const roleColor = (r) => {
  for (const [re, c] of ROLE_COL) if (re.test(r || "")) return c;
  return 0x9fb6d3;
};

const EAST = [
  "BR-PORT-FOUAD",
  "BR-RAS-ELESH",
  "BR-KAP",
  "BR-KANTARA01",
  "BR-BALLAH",
  "BR-FERDAN01",
  "BR-KOBA",
  "BR-IRSAL",
  "BR-TOSSON",
  "BR-FANARA",
  "BR-GENIVA",
  "BR-SOUTH-GENIVA",
  "BR-SHALOFA",
  "BR-SOUTH-SHALOFA",
  "BR-PORT-TAWFIK",
];
const META = {
  "DC-PORTSAID": { title: "Port Said DC", grp: "Data centers", pos: [-34, -80], c: C.p1 },
  "DC-ISMAILIA": { title: "Ismailia DC", grp: "Data centers", pos: [-36, 0], c: C.mpls },
  "DC-SUEZ": { title: "Suez DC", grp: "Data centers", pos: [-34, 80], c: C.p1 },
  "CC-ISMAILIA": {
    title: "Ismailia Control Center",
    grp: "Control and offices",
    pos: [-92, -14],
    c: C.canal,
  },
  "BR-MARINA": { title: "Marina Office", grp: "Control and offices", pos: [-88, -56], c: C.canal },
  "BR-GOV": {
    title: "Crises Office (GOV)",
    grp: "Control and offices",
    pos: [-88, 30],
    c: C.canal,
  },
  "X-T6": { title: "Terminal 6", grp: "Control and offices", pos: [-70, 48], c: 0xb9a48f },
  "X-SSB": { title: "SSB", grp: "Control and offices", pos: [-132, 8], c: 0x60789a, ghost: true },
  "X-ADM": { title: "ADM", grp: "Control and offices", pos: [-132, -34], c: 0x60789a, ghost: true },
};
const RTITLE = {
  "BR-PORT-FOUAD": "Port Fouad",
  "BR-RAS-ELESH": "Ras El-Esh",
  "BR-KAP": "KAP",
  "BR-KANTARA01": "Kantara",
  "BR-BALLAH": "Ballah",
  "BR-FERDAN01": "East Ferdan",
  "BR-KOBA": "Koba",
  "BR-IRSAL": "Irsal (Ismailia radar)",
  "BR-TOSSON": "Tosson",
  "BR-FANARA": "Fanara",
  "BR-GENIVA": "Geniva",
  "BR-SOUTH-GENIVA": "South Geniva",
  "BR-SHALOFA": "Shalofa",
  "BR-SOUTH-SHALOFA": "South Shalofa",
  "BR-PORT-TAWFIK": "Port Tawfik",
};
const CATB = new Set([
  "BR-TOSSON",
  "BR-SHALOFA",
  "BR-GENIVA",
  "BR-SOUTH-SHALOFA",
  "BR-SOUTH-GENIVA",
  "BR-FANARA",
  "BR-PORT-TAWFIK",
]);
EAST.forEach((k, i) => {
  META[k] = {
    title: RTITLE[k],
    grp: "Radar sites, north to south",
    pos: [i % 2 ? 46 : 26, -91 + i * 13],
    c: CATB.has(k) ? (PLAIN ? 0xb5527a : 0xff8fb0) : PLAIN ? 0x3b6ea8 : 0x6ea8ff,
    ghost: k === "BR-FANARA",
  };
});
const GHOST_DEV = {
  "BR-SSB-A-SW01": "X-SSB",
  "BR-ADM-A-SW01": "X-ADM",
  "BR-FANARA-CE01": "BR-FANARA",
};

const sites = {},
  devs = {},
  eps = [],
  links = [];
for (const k in META) sites[k] = { key: k, ...META[k], devices: [], endpoints: [], epMap: {} };
for (const s of DATA.sites)
  for (const d of s.devices) {
    const o = {
      id: d.name,
      name: d.name,
      ip: d.ip,
      cell: d.cell,
      ports: d.ports,
      site: sites[s.key],
      kind: kindOf(d.name),
      net: true,
      peers: [],
    };
    devs[d.name] = o;
    sites[s.key].devices.push(o);
  }
