/* The whole network in one place for the browser: the port mapping (/api/topology) joined with the IP
   list, so that a device, an address, a port, a cable or a VLAN can be found from any page.
   NET holds the data and answers questions about it; FIND is the search box in the top bar.
   Loaded after shell.js by both web/index.html and web3d/index.html. */
"use strict";

const NET = (() => {
  const SITE_KIND = { radar: "Radar site", dc: "Data center", cc: "Control center", office: "Office" };
  const DEV_KIND = { router: "Router", switch: "Switch", fw: "Firewall" };
  const STATUS = { up: "Up", down: "Down", unreachable: "Cut off", unknown: "No data yet", unmonitored: "Not monitored", listed: "Not pinged" };
  const blank = (s) => !s || s === "—" || s === "-";
  // the port mapping writes a fibre port of the far side as "G1/1/1 (SFP)"; the device calls it G1/1/1
  const bare = (p) => (blank(p) ? "" : String(p).replace(/\s*\(SFP\)$/, ""));
  const num = (a, b) => String(a || "").localeCompare(String(b || ""), undefined, { numeric: true });
  // what each VLAN is for, from the low level design; one that is not here goes by what is in it
  const VLAN_FOR = {
    2: "Underlay to the firewall", 3: "Underlay to the firewall, second path", 4: "CE01 to the firewall, transport", 5: "CE01 to the firewall, transport",
    6: "CE02 to the firewall, transport", 7: "CE02 to the firewall, transport", 8: "CE01 to the firewall, service", 9: "CE02 to the firewall, service",
    10: "SD-WAN controllers", 11: "SD-WAN controllers", 12: "SD-WAN controllers", 20: "GOV and Terminal 6", 21: "GOV and Terminal 6, backup way",
    99: "Management of the network devices", 100: "VTS servers", 101: "VTS clients", 102: "Radar site equipment", 200: "Informatics servers", 201: "Informatics clients",
    300: "CCTV servers", 301: "CCTV", 302: "CCTV cameras", 400: "Test", 500: "Backup", 602: "Web terminals", 700: "Time servers (NTP)",
  };
  let P = null,
    N = null,
    live = null;

  const script = (src) =>
    new Promise((ok, bad) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = ok;
      s.onerror = () => bad(new Error("Could not load " + src));
      document.head.append(s);
    });

  /* load once; the page may hand over the topology it already has */
  function load(topo) {
    if (!P)
      P = Promise.all([
        topo || fetch("/api/topology", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText)))),
        window.VTS_DATA ? 0 : script("/3d/data/network-data.js"),
      ])
        .then(([t]) => (N = build(t, (window.VTS_DATA && window.VTS_DATA.ip) || {})))
        .catch((e) => {
          P = null;
          throw e;
        });
    return P;
  }

  /* "102" is one VLAN; "Trunk 100,200" and "100,200" are several on a trunk; "L3", "N/A" are none */
  function vlansOf(v) {
    const s = String(v == null ? "" : v).trim();
    const m = /^(Trunk )?([\d,\s]+)$/.exec(s);
    if (!m) return { ids: [], trunk: /^Trunk/.test(s) };
    const ids = m[2].split(",").map((x) => x.trim()).filter(Boolean);
    return { ids, trunk: !!m[1] || ids.length > 1 };
  }
  const toInt = (ip) => ip.split(".").reduce((a, x) => a * 256 + +x, 0);
  const toIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");
  const isIp = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split(".").every((x) => +x < 256);
  function netOf(ip, mask) {
    const size = 2 ** 32 - toInt(mask),
      base = Math.floor(toInt(ip) / size) * size;
    return { base, size, text: `${toIp(base)}/${32 - Math.round(Math.log2(size))}` };
  }

  function build(t, list) {
    const sites = new Map(t.sites.map((s) => [s.key, { ...s, kindText: SITE_KIND[s.kind] || "Site", devs: [], hosts: [], cables: [] }]));
    const devs = new Map(),
      hosts = [],
      byKey = new Map(),
      at = new Map(), // "device|port" -> host
      ips = new Map(); // address -> what has it
    for (const d of t.devices) {
      const x = { ...d, kindText: DEV_KIND[d.kind] || d.kind };
      devs.set(d.name, x);
      if (sites.has(d.site)) sites.get(d.site).devs.push(x);
      if (d.ip && !ips.has(d.ip)) ips.set(d.ip, { dev: x });
    }
    const addHost = (h) => {
      hosts.push(h);
      byKey.set(h.key, h);
      if (sites.has(h.site)) sites.get(h.site).hosts.push(h);
      if (h.ip && !ips.has(h.ip)) ips.set(h.ip, { host: h });
    };
    for (const h of t.hosts) {
      const rec = list[h.name] && list[h.name].ip === h.ip ? list[h.name] : null;
      const x = { ...h, rec, pinged: true };
      addHost(x);
      for (const c of h.conns) at.set(c.dev + "|" + c.port, x);
    }
    // what the IP list knows and no port leads to: the virtual machines, mostly
    for (const [name, r] of Object.entries(list)) {
      if (devs.has(name) || hosts.some((h) => h.name === name && h.ip === r.ip)) continue;
      const same = ips.get(r.ip);
      if (same && same.host) {
        // one address, two names: the port mapping and the IP list differ. Only the network is taken from
        // the list then; what it says about the machine may be about another one
        same.host.aka = name;
        same.host.akaRole = r.comp || "";
        same.host.rec = same.host.rec || { gw: r.gw, mask: r.mask, loc: r.loc };
        continue;
      }
      if (same) continue;
      addHost({ key: `${name}|${r.ip}`, name, ip: r.ip, site: r.site || null, vlan: r.vlan == null ? null : String(r.vlan), role: r.comp || "", conns: [], rec: r, pinged: false, virtual: r.type === "Virtual" });
    }

    /* cables: each one once, with its two ends */
    const cables = [],
      seen = new Map(),
      ofPort = new Map(),
      rows = new Map(); // "device|port" -> its row in the port mapping
    for (const d of t.devices)
      for (const p of d.ports) {
        rows.set(`${d.name}|${p.p}`, p);
        if (p.st !== "Active" || blank(p.dst)) continue;
        const me = `${d.name}|${p.p}`;
        const peer = devs.get(p.dst);
        const far = `${p.dst}|${bare(p.dp)}`;
        const id = [me, far].sort().join("~");
        let c = peer && seen.get(id);
        if (c) {
          c.label = c.label || p.label;
          c.knc = c.knc || p.knc;
          if (c.b.dev === d.name) c.b.row = p;
        } else {
          const h = peer ? null : at.get(me);
          c = {
            id: cables.length,
            a: { dev: d.name, port: p.p, row: p },
            b: peer ? { dev: peer.name, port: bare(p.dp) } : { host: h ? h.key : null, name: p.dst, port: bare(p.dp) },
            label: p.label || "",
            knc: p.knc || "",
            vlan: p.vlan,
            link: p.link || "",
            role: p.role || "",
            type: !peer ? "host" : peer.site !== d.site ? "wan" : "net",
            sites: [...new Set([d.site, peer ? peer.site : d.site])],
          };
          cables.push(c);
          if (peer) seen.set(id, c);
          for (const s of c.sites) if (sites.has(s)) sites.get(s).cables.push(c);
        }
        ofPort.set(me, c);
        if (peer) ofPort.set(far, c);
      }

    /* a backup port and the port it stands in for, from its note: "Backup of A-SW01 G1/0/24 (not connected)" */
    const primary = new Map(),
      standby = new Map();
    for (const d of t.devices)
      for (const p of d.ports) {
        if (p.st !== "Backup") continue;
        const m = /Backup of (?:([\w-]+) )?((?:G|T|Te|Port)[\d/]+|SFP)/.exec(p.note || "");
        if (!m) continue;
        const stem = d.name.replace(/\d+$/, "");
        const near = t.devices
          .filter((x) => x.site === d.site && (m[1] ? x.name.endsWith(m[1]) : x === d || x.name.replace(/\d+$/, "") === stem))
          .sort((x, y) => (y === d) - (x === d));
        for (const x of near) {
          const q = x.ports.find((r) => r !== p && r.st === "Active" && String(r.p).replace(/ \(.*\)$/, "") === m[2]);
          if (!q) continue;
          primary.set(`${d.name}|${p.p}`, { dev: x.name, port: q.p });
          standby.set(`${x.name}|${q.p}`, { dev: d.name, port: p.p });
          break;
        }
      }

    /* VLANs: the same number is another network at another site, so each site has its own entry */
    const vlans = new Map();
    const vl = (id, site) => {
      const v = vlans.get(id) || vlans.set(id, { id, sites: new Map() }).get(id);
      return v.sites.get(site) || v.sites.set(site, { site, vlan: id, net: null, gw: "", hosts: [], devs: [], ports: [], trunks: 0 }).get(site);
    };
    for (const h of hosts) {
      const { ids, trunk } = vlansOf(h.vlan);
      if (!h.site || trunk || ids.length !== 1) continue;
      const e = vl(ids[0], h.site);
      e.hosts.push(h);
      if (h.rec && h.rec.gw && !e.gw) e.gw = h.rec.gw;
      if (h.ip && h.rec && isIp(h.rec.mask || "") && !e.net) e.net = netOf(h.ip, h.rec.mask);
    }
    for (const d of t.devices)
      for (const p of d.ports) {
        const { ids, trunk } = vlansOf(p.vlan);
        for (const id of ids) {
          const e = vl(id, d.site);
          if (trunk) e.trunks++;
          else e.ports.push({ dev: d.name, p });
        }
      }
    // the devices answer on VLAN 99, out of 100.125.0.0/16 (low level design)
    for (const d of devs.values()) if (/^100\.125\./.test(d.ip || "") && sites.has(d.site)) vl("99", d.site).devs.push(d);
    for (const v of vlans.values()) {
      v.uses = uses([...v.sites.values()].flatMap((e) => e.hosts));
      const why = VLAN_FOR[v.id] || v.uses[0] || roles([...v.sites.values()].flatMap((e) => e.ports.map((x) => x.p.role)));
      v.use = why || "";
      v.hosts = [...v.sites.values()].reduce((n, e) => n + e.hosts.length, 0);
      for (const e of v.sites.values()) e.hosts.sort((a, b) => num(a.ip, b.ip));
    }
    return { sites, devs, hosts, byKey, at, ips, cables, ofPort, rows, primary, standby, vlans, generated: t.generated };
  }
  const roles = (l) => {
    const n = {};
    for (const r of l) if (r && r !== "Spare") n[r] = (n[r] || 0) + 1;
    return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || "";
  };
  /* what is in a VLAN, in the words of the IP list */
  function uses(hs) {
    const n = new Map();
    for (const h of hs) if (h.role && h.role !== "VTS") n.set(h.role, (n.get(h.role) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  }

  /* the subnet an address falls in, whether or not anything has that address */
  function subnetOf(ip) {
    if (!N || !isIp(ip)) return null;
    const i = toInt(ip);
    for (const v of N.vlans.values()) for (const e of v.sites.values()) if (e.net && i >= e.net.base && i < e.net.base + e.net.size) return e;
    return null;
  }
  /* the first addresses of a subnet that nothing in the port mapping or the IP list has */
  function freeIps(e, n) {
    const out = [];
    if (!e.net) return out;
    for (let i = e.net.base + 1; i < e.net.base + e.net.size - 1 && out.length < n; i++) {
      const ip = toIp(i);
      if (ip !== e.gw && !N.ips.has(ip)) out.push(ip);
    }
    return out;
  }

  /* ---- live state, out of the payload every page already receives */
  const devState = (name) => ((live && live.devices[name]) || {}).status || "unknown";
  const hostState = (h) => (!h || !h.pinged ? "listed" : ((live && live.hosts[h.key]) || {}).status || "unknown");
  // what was read of a port; a device that is down keeps its last reading, and "up" is no longer true then
  function portLive(dev, port) {
    const l = (((live && live.devices[dev]) || {}).ports || {})[port] || null;
    return l && l.oper === "up" && ["down", "unreachable"].includes(devState(dev)) ? null : l;
  }
  /* one word for a port: up, down, shut, idle (a backup or free port with no link) or none (no reading) */
  function portState(dev, port) {
    const l = portLive(dev, port),
      p = N.rows.get(`${dev}|${port}`) || {};
    if (!l) return "none";
    if (l.admin === "down") return "shut";
    if (l.oper === "up") return "up";
    return p.st === "Active" && !blank(p.dst) ? "down" : "idle"; // nothing is said to be in it
  }
  function cableState(c) {
    const a = devState(c.a.dev),
      dead = (s) => s === "down" || s === "unreachable";
    if (dead(a) || (c.b.dev && dead(devState(c.b.dev)))) return "down";
    const pa = portLive(c.a.dev, c.a.port),
      pb = c.b.dev && portLive(c.b.dev, c.b.port);
    if ((pa && pa.oper === "down") || (pb && pb.oper === "down")) return "down";
    if ((pa && pa.oper === "up") || (pb && pb.oper === "up")) return "up";
    return "unknown";
  }
  /* the uplinks of a site: transport, state and the far end */
  function wanOf(key) {
    const s = N.sites.get(key);
    return s ? s.cables.filter((c) => c.type === "wan" && /^(MPLS|Private1)/i.test(c.role)).map((c) => ({ c, name: /^mpls/i.test(c.role) ? "MPLS" : "Private1", st: cableState(c) })) : [];
  }
  function siteState(key) {
    const s = N.sites.get(key),
      o = { up: 0, devs: 0, hup: 0, hosts: 0, bad: [] };
    for (const d of s.devs) {
      const st = devState(d.name);
      if (st === "unknown" || st === "unmonitored") continue;
      o.devs++;
      if (st === "up") o.up++;
      else o.bad.push(d.name);
    }
    for (const h of s.hosts) {
      const st = hostState(h);
      if (st !== "up" && st !== "down") continue;
      o.hosts++;
      if (st === "up") o.hup++;
    }
    const risk = typeof ZBX !== "undefined" ? ZBX.of(key) : [];
    o.risks = risk.length;
    o.st = o.bad.length || risk.some((p) => p.level >= 3) ? "bad" : o.hup < o.hosts || risk.length ? "warn" : o.devs ? "ok" : "none";
    return o;
  }

  /* ---- addresses of the pages */
  const E = encodeURIComponent;
  const url = {
    site: (k) => `/#/site/${E(k)}`,
    dev: (n) => `/#/device/${E(n)}`,
    port: (n, p) => `/#/device/${E(n)}/port/${E(p)}`,
    host: (k) => `/#/host/${E(k)}`,
    vlan: (id) => `/#/vlan/${E(id)}`,
    mapSite: (k) => `/3d/?site=${E(k)}`,
    mapDev: (n) => `/3d/?dev=${E(n)}`,
    mapPort: (n, p) => `/3d/?dev=${E(n)}&port=${E(p)}`,
    mapHost: (k) => `/3d/?host=${E(k)}`,
    test: (ip) => `/3d/?view=sim&from=${E(ip)}`,
  };

  /* ---- search ---- */
  // "GigabitEthernet1/0/7", "gi1/0/7" and "1/0/7" are all G1/0/7
  const portKey = (s) => s.toLowerCase().replace(/^(gigabitethernet|gig|gi|ge|g)(?=\d)/, "");
  const looksPort = (w) => /^(gigabitethernet|gig|gi|ge|g)?\d+\/\d+(\/\d+)?$/.test(w) || /^port\d+$/.test(w);
  const GOTO = [
    ["See what fails if a device goes down", "failure test drill what if outage plan backup cables", "/3d/?view=failure"],
    ["Test a connection between two points", "ping packet simulator tracer trace path traceroute reach", "/3d/?view=sim"],
    ["Follow traffic from one site to another", "path flow route traffic mpls private1", "/3d/?view=flows"],
    ["Find a free port", "spare unused empty port", "/#/cables?show=free"],
    ["See the backup ports", "standby reserve not connected", "/#/cables?show=backup"],
    ["Overview", "home dashboard summary", "/#/overview"],
    ["Map", "satellite canal", "/3d/"],
    ["Topology in 3D", "racks physical logical network", "/3d/?view=network"],
    ["2D schematic", "flat diagram all devices", "/#/map"],
    ["Problems", "alarm alert fault down wrong", "/#/problems"],
    ["Problem history", "past ended old", "/#/problems/history"],
    ["Root cause", "analysis finding why ai assistant ask", "/#/analysis"],
    ["Incidents and cable plans", "outage steps moved", "/#/incidents"],
    ["Zabbix", "risk trigger", "/#/zabbix"],
    ["Logs", "syslog trap event", "/#/logs"],
    ["People", "user account sign in login logon active directory ad who", "/#/people", 1],
    ["Sign-in activity", "login logon log who refused password lockout", "/#/people/activity", 1],
    ["Sites", "location branch radar", "/#/sites"],
    ["Devices", "router switch firewall inventory", "/#/devices"],
    ["Hosts", "server workstation virtual machine vm printer camera ups", "/#/hosts"],
    ["Cables and ports", "label knc patch", "/#/cables"],
    ["VLANs and subnets", "ip plan address gateway", "/#/vlans"],
    ["Help", "how glossary words meaning keys", "/#/help"],
    ["Change your password", "account login", "/#/password"],
    ["SNMP settings of the devices", "community v3 monitor", "/#/devices?snmp=1", 1],
    ["Alarm limits", "trigger threshold cpu memory latency loss", "/#/settings/monitoring", 1],
    ["Alerts by e-mail, Teams and Telegram", "notification smtp webhook", "/#/settings/alerts", 1],
    ["Users", "account role add delete password", "/#/settings/users", 1],
    ["Zabbix connection", "settings token api", "/#/settings/zabbix", 1],
    ["Active Directory connection", "settings domain controller token accounts", "/#/settings/ad", 1],
    ["SD-WAN connection", "settings vmanage api", "/#/settings/sdwan", 1],
    ["AI assistant settings", "model ollama", "/#/settings/ai", 1],
    ["Audit log", "who changed what", "/#/settings/audit", 1],
  ];
  let admin = false;
  let docs = null;
  let people = []; // accounts of the directory, for administrators only
  function index() {
    if (docs) return docs;
    docs = [];
    const put = (kind, title, sub, code, hay, href, extra) => docs.push({ kind, title, sub, code, hay: hay.toLowerCase(), t: title.toLowerCase(), href, ...extra });
    const sn = (k) => (N.sites.get(k) || {}).name || "";
    for (const s of N.sites.values()) put("site", s.name, s.kindText, "", `${s.name} ${s.key} ${s.kindText} site`, url.site(s.key), { map: url.mapSite(s.key), ref: { site: s.key } });
    for (const d of N.devs.values())
      put("dev", d.name, `${d.kindText}, ${sn(d.site)}`, d.ip || "", `${d.name} ${d.ip || ""} ${sn(d.site)} ${d.kindText} ${d.model || ""}`, url.dev(d.name), { map: url.mapDev(d.name), ref: { dev: d.name } });
    for (const h of N.hosts)
      put("host", h.name, [h.role && h.role !== "VTS" ? h.role : "", sn(h.site)].filter(Boolean).join(", "), h.ip || "", `${h.name} ${h.aka || ""} ${h.ip || ""} ${h.role || ""} ${sn(h.site)} ${h.virtual ? "virtual machine vm" : ""} ${(h.rec && h.rec.desc) || ""}`, url.host(h.key), {
        map: h.conns.length ? url.mapHost(h.key) : "",
        ref: { host: h.key },
      });
    for (const d of N.devs.values())
      for (const p of d.ports) {
        const to = !blank(p.dst) ? (p.st === "Backup" ? "backup for " : "to ") + p.dst : p.st === "Spare" ? "free" : p.role || "";
        put("port", `${d.name} ${p.p}`, to, "", `${d.name} ${p.p}`, url.port(d.name, p.p), { map: url.mapPort(d.name, p.p), pk: portKey(p.p), dl: d.name.toLowerCase(), ref: { dev: d.name, port: p.p } });
      }
    for (const c of N.cables) {
      const far = c.b.dev || c.b.name;
      put("cable", c.label || (c.knc ? "KNC " + c.knc : "Cable"), `${c.a.dev} ${c.a.port} to ${far} ${c.b.port || ""}`, c.knc || "", `${c.label} ${c.knc} ${c.a.dev} ${c.a.port} ${far} ${c.b.port || ""}`, url.port(c.a.dev, c.a.port), {
        tag: `${c.label} ${c.knc}`.toLowerCase(),
        map: url.mapPort(c.a.dev, c.a.port),
        ref: { dev: c.a.dev, port: c.a.port },
      });
    }
    for (const v of N.vlans.values())
      for (const e of v.sites.values())
        if (e.net) put("net", e.net.text, `VLAN ${v.id} at ${sn(e.site)}${v.use ? ", " + v.use : ""}`, e.gw ? "gateway " + e.gw : "", `${e.net.text} subnet network`, `${url.vlan(v.id)}/${E(e.site)}`);
    for (const v of N.vlans.values())
      put("vlan", "VLAN " + v.id, `${v.sites.size} site${v.sites.size === 1 ? "" : "s"}${v.use ? ", " + v.use : ""}`, "", `vlan ${v.id} ${v.use} ${v.uses.join(" ")}`, url.vlan(v.id), { id: v.id });
    for (const p of people) put("person", p.display || p.name, [p.display ? p.name : "", p.dept].filter(Boolean).join(", "), "", `${p.name} ${p.display} ${p.dept} person user account`, `/#/person/${E(p.id)}`, { adm: 1 });
    for (const [t, words, href, adm] of GOTO) put("go", t, "", "", `${t} ${words}`, href, { adm });
    return docs;
  }
  const LABEL = { site: "Sites", dev: "Devices", host: "Hosts", port: "Ports", cable: "Cables", vlan: "VLANs", net: "Subnets", person: "People", go: "Go to" };
  const SHOW = { site: 4, dev: 6, host: 7, port: 6, cable: 5, vlan: 3, net: 3, person: 6, go: 4 };
  const ALL = { dev: "/#/devices", host: "/#/hosts", cable: "/#/cables", vlan: "/#/vlans", site: "/#/sites", person: "/#/people" };
  function search(text) {
    const q = text.trim().toLowerCase().replace(/\bknc\s+/g, "");
    const words = q.split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const ports = words.filter(looksPort),
      rest = words.filter((w) => !looksPort(w));
    const hits = {};
    for (const d of index()) {
      let s = 0;
      if (d.adm && !admin) continue;
      if (d.kind === "port") {
        // ports are only what is meant when the words hold a port
        if (!ports.length || !ports.every((w) => d.pk === portKey(w)) || !rest.every((w) => d.dl.includes(w))) continue;
        s = rest.length ? 70 : 20;
      } else if (d.kind === "cable") {
        if (words.every((w) => d.tag.includes(w))) s = d.tag.split(" ").includes(q) ? 90 : 45;
        else if (words.length > 1 && words.every((w) => d.hay.includes(w))) s = 12;
        else continue;
      } else if (d.kind === "vlan") {
        if (q === d.id || q === "vlan " + d.id || q === "vlan" + d.id) s = 95;
        else if (words.every((w) => d.hay.includes(w)) && !/^\d+$/.test(q)) s = 25;
        else continue;
      } else {
        if (!words.every((w) => d.hay.includes(w))) continue;
        if (d.t === q || d.code === q) s = 100;
        else if (d.t.startsWith(q) || (d.code && d.code.startsWith(q))) s = 60;
        else if (words.every((w) => d.t.includes(w))) s = 50;
        else s = d.kind === "go" ? 15 : 30;
        if (d.kind === "net" && /^\d+(\.\d+)+/.test(q)) s = 110;
        s += d.kind === "site" ? 6 : d.kind === "dev" ? 4 : 0;
      }
      (hits[d.kind] = hits[d.kind] || []).push([s, d]);
    }
    const out = Object.entries(hits).map(([kind, l]) => {
      l.sort((a, b) => b[0] - a[0] || num(a[1].code || a[1].t, b[1].code || b[1].t));
      const more = l.length - SHOW[kind];
      return { kind, label: LABEL[kind], best: l[0][0], items: l.slice(0, SHOW[kind]).map((x) => x[1]), n: l.length, all: more > 0 && ALL[kind] ? `${ALL[kind]}?q=${E(text.trim())}` : "" };
    });
    // an address nobody has still belongs somewhere
    if (isIp(q) && !N.ips.has(q)) {
      const e = subnetOf(q);
      out.push({
        kind: "ip",
        label: "Address",
        best: 200,
        n: 1,
        items: [
          e
            ? { title: q, sub: q === e.gw ? `Gateway of VLAN ${e.vlan} at ${(N.sites.get(e.site) || {}).name}` : `Not in the lists. It falls in VLAN ${e.vlan} at ${(N.sites.get(e.site) || {}).name}, ${e.net.text}`, code: "", href: `${url.vlan(e.vlan)}/${E(e.site)}` }
            : { title: q, sub: "Not in the lists, and in none of their subnets", code: "", href: "/#/vlans" },
        ],
      });
    }
    return out.sort((a, b) => b.best - a.best);
  }

  return {
    load,
    search,
    subnetOf,
    freeIps,
    devState,
    hostState,
    portLive,
    portState,
    cableState,
    siteState,
    wanOf,
    vlansOf,
    url,
    num,
    blank,
    STATUS,
    GOTO,
    get data() {
      return N;
    },
    get live() {
      return live;
    },
    setLive: (s) => (live = s),
    setAdmin: (on) => {
      admin = on;
      if (!on) return void ((people = []), (docs = null));
      fetch("/api/people", { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : { people: [] }))
        .then((d) => ((people = d.people.filter((p) => !p.gone)), (docs = null)))
        .catch(() => {});
    },
    forget: () => ((P = N = docs = null)),
  };
})();

/* ---------------------------------------------------------------- the search box */
const FIND = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const KEY = "nettwin.recent";
  let q, box, hook, rows = [];

  const recent = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY) || "[]").filter((x) => x && x.href && x.title).slice(0, 5);
    } catch (e) {
      return [];
    }
  };
  function remember(d) {
    if (d.kind === "go" || d.kind === "ip") return;
    const x = { kind: d.kind, title: d.title, sub: d.sub, code: d.code, href: d.href, map: d.map, ref: d.ref };
    try {
      localStorage.setItem(KEY, JSON.stringify([x, ...recent().filter((r) => r.href !== d.href)].slice(0, 5)));
    } catch (e) {
      /* private window: nothing is remembered */
    }
  }
  /* go: takes over a result on the 3D page, which can show it without leaving */
  function mount(slot, go) {
    hook = go;
    slot.insertAdjacentHTML(
      "beforeend",
      `<div class="tb-find" role="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input id="gq" type="search" autocomplete="off" spellcheck="false" placeholder="Find a device, host, IP, port, cable or VLAN" aria-label="Search the network" aria-controls="gHits"><kbd aria-hidden="true">Ctrl K</kbd>
      <div id="gHits" class="tb-hits" hidden></div></div>`,
    );
    q = document.getElementById("gq");
    box = document.getElementById("gHits");
    q.addEventListener("input", draw);
    q.addEventListener("focus", () => {
      NET.load().then(() => document.activeElement === q && draw()).catch(() => fail());
      draw();
    });
    q.addEventListener("keydown", (e) => {
      const as = [...box.querySelectorAll(".hit")],
        i = as.findIndex((a) => a.classList.contains("on"));
      if (e.key === "Enter") {
        e.preventDefault();
        if (as[i]) pick(rows[+as[i].dataset.i], e.ctrlKey || e.metaKey);
      } else if (e.key === "Escape") {
        e.stopPropagation();
        close();
        q.blur();
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && as.length) {
        e.preventDefault();
        if (as[i]) as[i].classList.remove("on");
        const n = as[(i + (e.key === "ArrowDown" ? 1 : as.length - 1)) % as.length];
        n.classList.add("on");
        n.scrollIntoView({ block: "nearest" });
      }
    });
    box.addEventListener("click", (e) => {
      const h = e.target.closest(".hit");
      if (!h) return void (e.target.closest("a") && close());
      if (e.ctrlKey || e.metaKey || e.shiftKey) return; // a new tab, as with any link
      const d = rows[+h.dataset.i];
      if (e.target.closest(".alt")) return void (remember(d), close());
      e.preventDefault();
      pick(d);
    });
    document.addEventListener("pointerdown", (e) => !e.target.closest(".tb-find") && close());
    document.addEventListener("keydown", (e) => {
      const t = e.target;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open();
      } else if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && !(t.closest && t.closest("input, textarea, select, [contenteditable], #term"))) {
        e.preventDefault();
        open();
      }
    });
  }
  function open(text) {
    if (text != null) q.value = text;
    q.focus();
    q.select();
    draw();
  }
  function close() {
    if (box) box.hidden = true;
  }
  function fail() {
    box.innerHTML = `<p>The list of the network could not be loaded. Check the connection to the server and try again.</p>`;
    box.hidden = false;
  }
  const stOf = (d) => {
    if (!NET.data || !NET.live || !d.ref) return "";
    if (d.ref.port) return d.ref.dev && NET.portState(d.ref.dev, d.ref.port);
    if (d.ref.dev) return NET.devState(d.ref.dev);
    if (d.ref.host) return NET.hostState(NET.data.byKey.get(d.ref.host));
    if (d.ref.site && NET.data.sites.has(d.ref.site)) return NET.siteState(d.ref.site).st;
    return "";
  };
  function hit(d) {
    const i = rows.push(d) - 1;
    // on the pages the second link is the map, on the map it is the page
    const alt = hook ? (d.ref ? [d.href, "Details"] : null) : d.map ? [d.map, "Map"] : null;
    return `<div class="hit${i ? "" : " on"}" data-i="${i}"><a href="${esc(d.href)}" tabindex="-1"><i class="sdot ${esc(stOf(d) || "off")}"></i><b>${esc(d.title)}</b><span>${esc(d.sub)}</span>${d.code ? `<code>${esc(d.code)}</code>` : ""}</a>${alt ? `<a class="alt" href="${esc(alt[0])}" tabindex="-1">${alt[1]}</a>` : ""}</div>`;
  }
  function draw() {
    rows = [];
    const t = q.value;
    if (!t.trim()) {
      const r = recent();
      box.innerHTML =
        (r.length ? `<h5>Opened before</h5>${r.map(hit).join("")}` : "") +
        `<h5>Common tasks</h5>${NET.GOTO.slice(0, 5).map(([title, , href]) => hit({ kind: "go", title, sub: "", href })).join("")}
        <p class="tip">Try <kbd>10.1.105</kbd> <kbd>SW03 1/0/7</kbd> <kbd>WN287</kbd> <kbd>VLAN 102</kbd> <kbd>printer</kbd></p>`;
    } else if (!NET.data) {
      box.innerHTML = `<p>Loading the list of the network…</p>`;
      NET.load().then(() => document.activeElement === q && draw()).catch(() => fail());
    } else {
      const g = NET.search(t);
      box.innerHTML = g.length
        ? g.map((x) => `<h5>${x.label}${x.all ? ` <a href="${esc(x.all)}">All ${x.n}</a>` : ""}</h5>${x.items.map(hit).join("")}`).join("")
        : `<p>Nothing matches “${esc(t.trim())}”. Try part of a name, an address, a cable label or a VLAN number.</p>`;
    }
    box.hidden = false;
    box.scrollTop = 0;
  }
  function pick(d, tab) {
    if (!d) return;
    remember(d);
    close();
    q.blur();
    if (tab) return void window.open(d.href, "_blank");
    if (hook && hook(d)) return;
    location.href = d.href;
  }
  return { mount, open, close };
})();
