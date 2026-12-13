/* Devices that have no port mapping, the links between devices and the hosts on each port */
"use strict";

// devices we only know from the other end of a cable
for (const n in GHOST_DEV) {
  const o = {
    id: n,
    name: n,
    ip: null,
    ports: [],
    site: sites[GHOST_DEV[n]],
    kind: "ghost",
    net: true,
    ghost: true,
    synth: true,
    peers: [],
  };
  devs[n] = o;
  o.site.devices.push(o);
}
// Terminal 6 is an external system, reached over two SHDSL links
{
  const n = "Terminal 6",
    o = {
      id: n,
      name: n,
      ip: null,
      ports: [],
      site: sites["X-T6"],
      kind: "ext",
      net: true,
      synth: true,
      peers: [],
    };
  devs[n] = o;
  o.site.devices.push(o);
}
// SD-WAN controllers are VMs on the DC ESXi hosts, shown only in the logical view
for (const [dc, city, list] of [
  [
    "DC-ISMAILIA",
    "Ismailia",
    [
      ["vManage", "primary"],
      ["vSmart", ""],
      ["vBond", "100.64.10.4"],
    ],
  ],
  [
    "DC-PORTSAID",
    "Port Said",
    [
      ["vManage", "DR"],
      ["vSmart", ""],
      ["vBond", "100.64.11.4"],
    ],
  ],
])
  for (const [n, x] of list) {
    const name = `${n} · ${city}`;
    const o = {
      id: name,
      name,
      ip: n === "vBond" ? x : null,
      ports: [],
      site: sites[dc],
      kind: "ctrl",
      ctrl: n,
      city,
      role2: x,
      net: true,
      hidden: true,
      peers: [],
    };
    devs[name] = o;
    sites[dc].devices.push(o);
  }
const linkClass = (p) => {
  const r = (p.role || "") + " " + (p.link || "");
  if (/MPLS/i.test(r)) return "mpls";
  if (/Private1/i.test(r)) return "p1";
  if (/Manage/i.test(r)) return "mgmt";
  if (/FW|Firewall|INSIDE|OUTSIDE|GOV|Terminal|SSB|ADM/i.test(r)) return "fw";
  if (/Underlay|INTERCO/i.test(r)) return "canal";
  return "lan";
};
// walk every port: a port that names a device is a link, anything else is a host
const seen = {};
for (const name in devs) {
  const d = devs[name];
  for (const p of d.ports) {
    if (!p.dst || p.st === "Spare" || p.dst === "—") continue;
    const t = devs[p.dst] || (p.dst === "Terminal 6 SHDSL" ? devs["Terminal 6"] : null);
    if (t) {
      const a = name + "|" + p.p,
        b = t.name + "|" + String(p.dp || "").replace(" (SFP)", "");
      const key = [a, b].sort().join("~") + (p.st === "Backup" ? "~B" : "");
      p._peer = t;
      if (seen[key]) {
        p._link = seen[key];
        continue;
      }
      const L = {
        a: d,
        b: t,
        pa: p.p,
        pb: p.dp,
        cls: linkClass(p),
        backup: p.st === "Backup",
        row: p,
        inter: d.site !== t.site,
        casc: /Backup path/i.test(p.role || ""),
      };
      seen[key] = L;
      p._link = L;
      links.push(L);
      if (!L.backup) {
        d.peers.push(t);
        t.peers.push(d);
      }
    } else {
      const s = d.site;
      let e = s.epMap[p.dst];
      if (!e) {
        const rec = DATA.ip[p.dst];
        e = s.epMap[p.dst] = {
          id: s.key + "/" + p.dst,
          name: p.dst,
          site: s,
          conns: [],
          rec,
          role: p.role,
          ip: rec ? rec.ip : null,
          vlan: rec ? rec.vlan : null,
        };
        s.endpoints.push(e);
        eps.push(e);
      }
      e.conns.push({ dev: d, port: p });
      if (!e.ip) {
        const m = IP_RE.exec(p.note || "");
        if (m) e.ip = m[0];
      }
      if (e.vlan == null && typeof p.vlan === "number") e.vlan = p.vlan;
      if (p.loc && !e.room) e.room = p.loc;
      p._ep = e;
    }
  }
}
// ghost devices get their far-end rows so the inspector is never empty
for (const L of links)
  for (const [me, other, pp, op] of [[L.b, L.a, L.pb, L.pa]])
    if (me.synth)
      me.ports.push({
        p: me.kind === "ext" ? "SHDSL link" : String(pp || "TBC"),
        role: L.row.role,
        vlan: L.row.vlan,
        dst: other.name,
        dp: op,
        link: L.row.link,
        st: L.backup ? "Backup" : "Active",
        est: L.row.est,
        _peer: other,
        _link: L,
        note: L.backup
          ? "Second firewall of the HA pair, not cabled"
          : L.casc
            ? "Backup path. Used when the Ismailia DC firewall path is down"
            : me.kind === "ext"
              ? "Primary SHDSL link"
              : undefined,
      });

$("#counts").innerHTML =
  `<b>${Object.values(sites).filter((s) => !s.ghost).length}</b> sites · <b>${Object.values(devs).filter((d) => !d.ghost && d.kind !== "ctrl" && d.kind !== "ext").length}</b> network devices · <b>${eps.length}</b> connected hosts · <b>${links.filter((l) => !l.backup).length}</b> live links`;

// the WAN edge of a site
const ceOf = (k) =>
  sites[k].devices.find((d) => d.kind === "router") ||
  sites[k].devices.find((d) => /-CE\d/.test(d.name));
