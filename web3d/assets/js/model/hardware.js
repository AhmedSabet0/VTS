/* Device models and their real front-panel port layouts */
"use strict";

/* ---- hardware: model of each device and its real front-panel ports */
const MEMBER = (n) => {
  const m = /(\d)$/.exec(n);
  return m ? +m[1] : 1;
};
const range = (pre, a, b, type) =>
  Array.from({ length: b - a + 1 }, (_, i) => ({ p: pre + (a + i), t: type }));
const HW = [
  // [name test, model, source, port layout builder, summary]
  [
    /-U-SW0[12]$/,
    "C9200L-24T-4G",
    "drawing (C9200L-24T); SFP uplinks from the port mapping",
    (n) => {
      const m = MEMBER(n);
      return range(`G${m}/0/`, 1, 24, "rj45").concat(range(`G${m}/1/`, 1, 4, "sfp"));
    },
    "24 × 1G RJ-45 + 4 × 1G SFP",
  ],
  [
    /^DC-ISMAILIA01-A-SW0[12]$/,
    "C9300-48T-E + C9300-NM-4G",
    "running config (switch 1 and 2 provision c9300-48t), CDP and the physical drawing; the logical drawing says 24T-E",
    (n) => {
      const m = MEMBER(n);
      return range(`G${m}/0/`, 1, 48, "rj45").concat(range(`G${m}/1/`, 1, 4, "sfp"));
    },
    "48 × 1G RJ-45 + 4 × 1G SFP (network module)",
  ],
  [
    /^DC-(PORTSAID|SUEZ)01-A-SW0[12]$/,
    "C9300-24T-E + C9300-NM-4G",
    "drawing (C9300-24T-E); 4 × 1G module from the port mapping",
    (n) => {
      const m = MEMBER(n);
      return range(`G${m}/0/`, 1, 24, "rj45").concat(range(`G${m}/1/`, 1, 4, "sfp"));
    },
    "24 × 1G RJ-45 + 4 × 1G SFP (network module)",
  ],
  [
    /^CC-ISMAILIA02-A-SW0[12]$/,
    "C9300-24P",
    "drawing",
    (n) => range(`G${MEMBER(n)}/0/`, 1, 24, "rj45"),
    "24 × 1G PoE+ RJ-45, network module slot not used",
  ],
  [
    /^BR-(MARINA01|GOV)-A-SW01$/,
    "C1300-24T-4G",
    "drawing",
    () => range("G1/0/", 1, 24, "rj45").concat(range("G1/0/", 25, 28, "sfp")),
    "24 × 1G RJ-45 + 4 × 1G SFP",
  ],
  [
    /^BR-.*-SW01$/,
    "C1300-24T-4G",
    "LLD (C1300); variant assumed same as Marina",
    () => range("G0/", 1, 24, "rj45").concat(range("G0/", 25, 28, "sfp")),
    "24 × 1G RJ-45 + 4 × 1G SFP",
  ],
  [
    /^(BR-.*|CC-ISMAILIA02)-CE01$/,
    "ISR1100X-4G",
    "drawing and LLD",
    () => range("G0/0/", 0, 3, "rj45"),
    "4 × 1G RJ-45",
  ],
  [
    /^CC-ISMAILIA02-FW0[12]$/,
    "FortiGate 101F",
    "confirmed by the network owner",
    () =>
      [
        { p: "MGMT", t: "rj45" },
        { p: "DMZ", t: "rj45" },
        { p: "WAN1", t: "rj45" },
        { p: "WAN2", t: "rj45" },
        { p: "HA1", t: "rj45" },
        { p: "HA2", t: "rj45" },
      ].concat(
        range("Port", 1, 12, "rj45"),
        range("Port", 13, 16, "sfp"),
        range("Port", 17, 20, "shared"),
        [
          { p: "X1", t: "sfp+" },
          { p: "X2", t: "sfp+" },
        ]
      ),
    "MGMT, DMZ, 2 × WAN, 2 × HA, 12 × 1G RJ-45, 4 × 1G SFP, 4 × 1G RJ-45/SFP shared, 2 × 10G SFP+ (FortiLink)",
  ],
  [
    /^DC-.*-CE0[12]$/,
    "C8300-1N1S-6T",
    "LLD (C8300); port layout from the Cisco datasheet",
    () => range("G0/0/", 0, 3, "rj45").concat(range("G0/0/", 4, 5, "sfp")),
    "6 × 1G built in (G0/0/0-3 RJ-45, G0/0/4-5 SFP), plus 1 NIM and 1 SM slot for modules",
  ],
];
const portKey = (s) =>
  String(s)
    .replace(/^Gi(?=\d)/, "G")
    .replace(/\s*\(SFP\)/, "")
    .trim();
for (const name in devs) {
  const d = devs[name];
  if (d.synth) continue;
  const spec = HW.find((h) => h[0].test(name));
  if (!spec) {
    d.hw = {
      model: null,
      total: null,
      note:
        d.kind === "fw"
          ? "FortiGate, model not in the drawing or the LLD"
          : "Model not in the drawing or the LLD",
    };
    continue;
  }
  const layout = spec[3](name),
    byKey = new Map(d.ports.map((p) => [portKey(p.p), p])),
    used = new Set(),
    out = [];
  for (const h of d.ports)
    if (!layout.some((l) => l.p === portKey(h.p)) && /^Gi?0\/0$/.test(portKey(h.p))) {
      out.push(h);
      used.add(h);
      h.t = "mgmt";
    } // OOB management port first
  for (const l of layout) {
    const p = byKey.get(l.p);
    if (p) {
      p.t = l.t;
      out.push(p);
      used.add(p);
    } else out.push({ p: l.p, t: l.t, st: "Spare", note: "Not in the port mapping", hwOnly: true });
  }
  const extra = d.ports.filter((p) => !used.has(p));
  extra.forEach((p) => (p.notOnModel = true));
  d.ports = out.concat(extra);
  d.hw = {
    model: spec[1],
    src: spec[2],
    total: layout.length,
    summary: spec[4],
    extra: extra.length,
    documented: d.ports.length - layout.length + layout.filter((l) => byKey.has(l.p)).length,
  };
}
