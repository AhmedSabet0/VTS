/* Logical view: one line per logical link, from logical topology sheet 1 */
"use strict";

// DCI triangle labels (underlay view)
const dciLabels = [];
for (const L of links) {
  if (L.backup || L.a.kind !== "usw" || L.b.kind !== "usw" || !L.inter) continue;
  const k = [L.a.site.key, L.b.site.key].sort().join("~");
  const lb = addLabel(
    "lb-net",
    esc(DCI[k] || "") + " · OSPF 1 area 0",
    L.curve.getPoint(0.5),
    C.canal
  );
  lb.show = false;
  dciLabels.push(lb);
}

const logicG = new THREE.Group();
logicG.visible = false;
scene.add(logicG);
const logicLinks = [],
  globalLL = [];
{
  const LCOL = {
      vpn0: VC.vpn0,
      vpn1: VC.vpn1,
      vpn500: VC.vpn500,
      service: VC.service,
      l2: VC.l2,
      ospf: VC.ospf,
      mpls: C.mpls,
      p1: C.p1,
      fw: C.fw,
    },
    spec = [];
  const dc = (pre, ces, o) => {
    const U = pre + "-U-SW01",
      F = pre + "-FW01",
      A = pre + "-A-SW01";
    spec.push([U, F, "vpn0", "Po2 · VLAN 2 · " + o.v2]);
    ces.forEach(([ce, v0, v1, m], i) =>
      spec.push(
        [F, ce, "vpn0", v0],
        [ce, F, "vpn1", v1],
        [ce, U, "vpn500", m],
        [ce, A, "vpn500", i ? "" : o.trunk + (ces.length > 1 ? " · both edges" : "")]
      )
    );
    spec.push([F, A, "service", "Po1 LACP · server VLANs " + o.vl + " · gateway on FW SERVICE"]);
  };
  dc(
    "DC-ISMAILIA01",
    [
      [
        "DC-ISMAILIA01-CE01",
        "VLAN 4, 5 · TLOCs .6/31 .8/31",
        "VLAN 8 · OSPF cost 1 · .14/31",
        "Gi0/0/3 · OSPF 500 cost 1",
      ],
      [
        "DC-ISMAILIA01-CE02",
        "VLAN 6, 7 · TLOCs .10/31 .12/31",
        "VLAN 9 · OSPF cost 100 · .16/31",
        "Gi0/0/3 · OSPF 500 cost 100",
      ],
    ],
    {
      v2: "100.64.12.2/31",
      vl: "100, 200, 300, 400",
      trunk: "Gi0/0/2 trunk · .99 mgmt · .20 GOV / T6",
    }
  );
  dc(
    "DC-PORTSAID01",
    [
      [
        "DC-PORTSAID01-CE01",
        "VLAN 4, 5 · TLOCs .6/31 .8/31",
        "VLAN 8 · OSPF 1 · .10/31",
        "Gi0/0/3 · OSPF 500 cost 100",
      ],
    ],
    { v2: "100.64.13.2/31", vl: "100, 101, 200, 201, 300", trunk: "Gi0/0/2 trunk · .99 mgmt" }
  );
  dc(
    "DC-SUEZ01",
    [
      [
        "DC-SUEZ01-CE01",
        "VLAN 4, 5 · TLOCs .6/31 .8/31",
        "VLAN 8 · OSPF 1 · .10/31",
        "Gi0/0/3 · OSPF 500 cost 300",
      ],
    ],
    { v2: "100.64.14.2/31", vl: "100, 101, 200, 201", trunk: "Gi0/0/2 trunk · .99 mgmt" }
  );
  spec.push(
    ["DC-ISMAILIA01-U-SW01", "vSmart · Ismailia", "vpn500", "VLAN 9 VPN 512 · VLAN 10-12 VPN 0"],
    ["DC-PORTSAID01-U-SW01", "vSmart · Port Said", "vpn500", "VLAN 9 VPN 512 · VLAN 10-12 VPN 0"]
  );
  spec.push(
    ["DC-PORTSAID01-A-SW01", "DC-PORTSAID01-A-SW03", "l2", "802.1Q trunk"],
    ["CC-ISMAILIA02-A-SW01", "CC-ISMAILIA02-A-SW03", "l2", "802.1Q trunk"],
    ["CC-ISMAILIA02-CE01", "CC-ISMAILIA02-FW01", "vpn1", "Gi0/0/2.21 · VLAN 21 · 100.64.75.8/30"]
  );
  for (const [a, b, n] of [
    ["DC-ISMAILIA01-U-SW01", "DC-PORTSAID01-U-SW01", "100.64.100.0/31"],
    ["DC-ISMAILIA01-U-SW01", "DC-SUEZ01-U-SW01", "100.64.100.2/31"],
    ["DC-PORTSAID01-U-SW01", "DC-SUEZ01-U-SW01", "100.64.100.4/31"],
  ])
    spec.push([a, b, "ospf", n + " · OSPF 1 area 0"]);
  for (const k in LSITE) {
    const L = LSITE[k],
      ce = ceOf(k);
    if (!ce) continue;
    spec.push(
      [ce.name, "DC-ISMAILIA01-U-SW01", "mpls", ""],
      [ce.name, (L.cat === "A" ? "DC-PORTSAID01" : "DC-SUEZ01") + "-U-SW01", "p1", ""]
    );
    const sw = sites[k].devices.find(
      (d) => d.kind === "asw" && (!d.twin || d.primary) && !/SW03$/.test(d.name)
    );
    if (sw)
      spec.push([
        ce.name,
        sw.name,
        "l2",
        "802.1Q trunk · VLAN " +
          L.gw.map((g) => g[0].slice(1)).join(", ") +
          " → VPN 1 · VLAN 99 → VPN 500",
      ]);
  }
  spec.push(
    ["DC-ISMAILIA01-FW01", "BR-GOV-A-SW01", "fw", "GOV primary · VLAN 20 · 100.64.75.3"],
    // the backup path of GOV, CC-ISMAILIA02-FW01 Port5, is not connected: it is in the sheet of both devices
    ["DC-ISMAILIA01-FW01", "Terminal 6", "fw", "Terminal 6 primary · SHDSL link"],
    ["CC-ISMAILIA02-FW01", "Terminal 6", "fw", "Terminal 6 backup · SHDSL link", 1]
  );
  const cnt = {},
    seenN = {};
  for (const x of spec) {
    const k = [x[0], x[1]].sort().join("~");
    cnt[k] = (cnt[k] || 0) + 1;
  }
  for (const [aN, bN, c, label, dashed] of spec) {
    const a = devs[aN],
      b = devs[bN];
    if (!a || !b) continue;
    const k = [aN, bN].sort().join("~"),
      i = (seenN[k] = (seenN[k] || 0) + 1),
      n = cnt[k],
      A = a.lposW || a.pos,
      B = b.lposW || b.pos,
      inter = a.site !== b.site,
      dist = A.distanceTo(B);
    const mid = A.clone().add(B).multiplyScalar(0.5);
    let off = (i - 1 - (n - 1) / 2) * 1.7;
    if (!inter && n === 1 && Math.abs(A.y - B.y) > 4) off = 2.6;
    const perp = new THREE.Vector3(B.z - A.z, 0, A.x - B.x);
    if (perp.length() < 0.5) perp.set(1, 0, 0);
    perp.normalize();
    if (inter) mid.y = Math.max(A.y, B.y) + 6 + dist * 0.22;
    mid.add(perp.multiplyScalar(off));
    const curve = new THREE.QuadraticBezierCurve3(A, mid, B),
      col = LCOL[c];
    let o;
    if (dashed) {
      o = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(curve.getPoints(48)),
        new THREE.LineDashedMaterial({
          color: col,
          dashSize: 1.4,
          gapSize: 1,
          transparent: true,
          opacity: 0.9,
        })
      );
      o.computeLineDistances();
    } else if (inter) {
      const m = new THREE.MeshBasicMaterial({
        map: flow(c),
        color: col,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: ADD,
      });
      m.userData = { base: 0.85 };
      linkMats.push(m);
      o = new THREE.Mesh(new THREE.TubeGeometry(curve, 56, PLAIN ? 0.07 : 0.14, 6, false), m);
    } else {
      const m = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.95 });
      m.userData = { base: 0.95 };
      linkMats.push(m);
      o = new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.075, 6, false), m);
    }
    const LL = {
      a,
      b,
      curve,
      color: col,
      inter,
      cls: c,
      label,
      obj: o,
      isLink: true,
      logical: true,
      dashed: !!dashed,
    };
    logicG.add(o);
    logicLinks.push(LL);
    o.userData.obj = LL;
    pick.push(o);
    if (label) {
      LL.lb = addLabel("lb-net", esc(label), curve.getPoint(0.5), col);
      LL.lb.show = false;
    }
  }
}

function showLL(list) {
  for (const l of logicLinks) if (l.lb) l.lb.show = false;
  for (const l of list || []) if (l.lb) l.lb.show = true;
}
