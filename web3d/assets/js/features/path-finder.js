/* Path between any two sites */
"use strict";

/* ---- path between any two sites */
const DCP = {
  "DC-ISMAILIA": "DC-ISMAILIA01",
  "DC-PORTSAID": "DC-PORTSAID01",
  "DC-SUEZ": "DC-SUEZ01",
};
const DCV = {
  "DC-ISMAILIA": ["100.64.12.6/31", "100.64.12.8/31"],
  "DC-PORTSAID": ["100.64.13.6/31", "100.64.13.8/31"],
  "DC-SUEZ": ["100.64.14.6/31", "100.64.14.8/31"],
};
const PATH_SITES = [
  "DC-ISMAILIA",
  "DC-PORTSAID",
  "DC-SUEZ",
  "CC-ISMAILIA",
  "BR-MARINA",
  "BR-GOV",
  "X-T6",
].concat(EAST);
const pathSel = { a: "BR-BALLAH", b: "DC-ISMAILIA", c: "mpls" };
const cascFirst = (k) =>
  k === "BR-GOV"
    ? ["BR-GOV-A-SW01", "L2", "access VLAN 100 / 301 → trunk", "GOV user"]
    : [
        "Terminal 6",
        "External",
        "Terminal 6 system → SHDSL link",
        "external system, primary link lands on FW Port5",
      ];
function legOf(k, color) {
  const L = LSITE[k],
    i = color === "mpls" ? 0 : 1;
  if (DCP[k]) {
    const p = DCP[k];
    return {
      entry: p + "-U-SW01",
      hops: [
        [p + "-A-SW01", "L2", "server VLAN → Po1", "server in " + sites[k].title],
        [p + "-FW01", "VDOM SERVICE", "server VLAN → VLAN 8", "default gateway, policy"],
        [
          p + "-CE01",
          "VPN 1 → VPN 0",
          "Gi0/0/1.8 → Gi0/0/0." + (4 + i),
          "encapsulate, TLOC " + DCV[k][i],
        ],
        [p + "-FW01", "VDOM TRANSPORT", "VLAN " + (4 + i) + " → VLAN 2 (Po2)", "ESP transit"],
      ],
    };
  }
  if (k === "BR-GOV" || k === "X-T6") {
    const d = legOf("DC-ISMAILIA", color);
    return {
      entry: d.entry,
      hops: [
        cascFirst(k),
        [
          "DC-ISMAILIA01-FW01",
          "VDOM SERVICE",
          "cascaded link → VLAN 20 100.64.75.3",
          "gateway of the cascaded site",
        ],
        [
          "DC-ISMAILIA01-CE01",
          "VPN 1 → VPN 0",
          "Gi0/0/2.20 → Gi0/0/0." + (4 + i),
          "static route, carried by OMP, encapsulate",
        ],
        d.hops[3],
      ],
    };
  }
  const ce = ceOf(k),
    sw = sites[k].devices.find(
      (d) => d.kind === "asw" && (!d.twin || d.primary) && !/SW03$/.test(d.name)
    ),
    hops = [];
  if (sw)
    hops.push([
      sw.name,
      "L2",
      "access VLAN " + L.gw[0][0].slice(1) + " → trunk",
      "host in " + L.gw[0][1].replace(".254/24", ".0/24"),
    ]);
  hops.push(
    [
      ce.name,
      "VPN 1",
      "Gi0/0/3" + L.gw[0][0] + " → OMP route",
      "gateway " + L.gw[0][1] + ", encapsulate",
    ],
    [
      ce.name,
      "VPN 0",
      i ? "Gi0/0/1 " + L.p1 + " (private1)" : "Gi0/0/0 " + L.mpls + " (mpls)",
      "IPsec tunnel to the far TLOC",
    ]
  );
  return {
    entry: (i ? (L.cat === "A" ? "DC-PORTSAID01" : "DC-SUEZ01") : "DC-ISMAILIA01") + "-U-SW01",
    hops,
  };
}
function buildPath(a, b, color) {
  if (a === b || !sites[a] || !sites[b]) return null;
  const ta = sites[a].title,
    tb = sites[b].title,
    cn = color === "mpls" ? "mpls" : "private1",
    local = (k) => k === "DC-ISMAILIA" || k === "BR-GOV" || k === "X-T6";
  const flip = (h) => [
    h[0],
    h[1].split(" → ").reverse().join(" → "),
    h[2].split(" → ").reverse().join(" → "),
    h[3]
      .replace("encapsulate", "decapsulate")
      .replace("IPsec tunnel to the far TLOC", "the tunnel ends here"),
  ];
  if (local(a) && local(b)) {
    const end = (k) =>
      k === "DC-ISMAILIA"
        ? ["DC-ISMAILIA01-A-SW01", "L2", "server VLAN → Po1", "server in Ismailia DC"]
        : cascFirst(k);
    return {
      t: ta + " → " + tb,
      d: "Both ends sit behind the Ismailia DC firewall.",
      mode: "logical",
      after:
        "The firewall SERVICE VDOM routes between the two segments, so this traffic never enters the SD-WAN.",
      hops: [
        end(a),
        ["DC-ISMAILIA01-FW01", "VDOM SERVICE", "routes between the two segments", "policy"],
        flip(end(b)),
      ],
    };
  }
  const A = legOf(a, color),
    B = legOf(b, color),
    hops = A.hops.slice(),
    ka = devs[A.entry].site.key,
    kb = devs[B.entry].site.key;
  if (A.entry === B.entry)
    hops.push([
      A.entry,
      "OSPF 1",
      "port to " + ta + " → port to " + tb,
      "underlay only, same switch stack",
    ]);
  else
    hops.push(
      [A.entry, "OSPF 1", "→ DC interconnect", "DCI " + DCI[[ka, kb].sort().join("~")]],
      [B.entry, "OSPF 1", "DC interconnect →", sites[kb].title + " underlay"]
    );
  for (const h of B.hops.slice().reverse()) hops.push(flip(h));
  const edge = (k) => LSITE[k] && !DCP[k];
  return {
    t: ta + " → " + tb,
    d:
      "Over the " +
      cn +
      " color." +
      (A.entry !== B.entry
        ? " The two ends land on different DCs, so the underlay crosses the DC interconnect."
        : ""),
    mode: "logical",
    after:
      edge(a) && edge(b)
        ? "The tunnel is direct between the two edges. The DC switch only routes the underlay, so with no centralized control policy no DC firewall is on the way. If this color fails, BFD moves the flow to the other color."
        : "If this color fails, BFD moves the flow to the other color.",
    hops,
  };
}
function pathPicker() {
  const opt = (sel) =>
    PATH_SITES.map(
      (k) => `<option value="${k}"${k === sel ? " selected" : ""}>${esc(sites[k].title)}</option>`
    ).join("");
  return `<div class="sec"><h4>Between any two sites</h4><div class="pick"><label for="pA">From</label><select id="pA">${opt(pathSel.a)}</select><label for="pB">To</label><select id="pB">${opt(pathSel.b)}</select></div>
    <div class="filters" style="margin-top:8px"><button type="button" class="chip" data-pc="mpls" aria-pressed="${pathSel.c === "mpls"}">mpls</button><button type="button" class="chip" data-pc="p1" aria-pressed="${pathSel.c === "p1"}">private1</button><button type="button" class="go" data-path="1">Show the path</button></div><p class="lead" id="pMsg"></p></div>`;
}
function runPath() {
  const a = $("#pA").value,
    b = $("#pB").value;
  pathSel.a = a;
  pathSel.b = b;
  const F = buildPath(a, b, pathSel.c);
  if (!F) {
    $("#pMsg").textContent = "Pick two different sites.";
    return;
  }
  showFlow(F);
}
