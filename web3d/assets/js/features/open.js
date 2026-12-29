/* Opens one thing on this page: a site, a device, a port with its cable, a host, a failure test or a
   path. The search box and the links of the other pages come through here. Loaded last.
     /3d/?dev=NAME            the device, inside its site
     /3d/?dev=NAME&port=PORT  and the cable of that port, lit from end to end
     /3d/?host=NAME|IP        the host
     /3d/?view=failure[&dev=NAME]   the failure test
     /3d/?view=flows[&site=KEY]     the path from that site to another one */
"use strict";

const OPEN3D = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const leaveSim = () => typeof PKT !== "undefined" && PKT.isOpen() && PKT.close();
  const endpoint = (key) => {
    const [name, ip] = key.split("|");
    return eps.find((e) => e.name === name && (ip == null || (e.ip || "") === ip));
  };
  // wait for the camera to arrive and the sheet to open
  async function arrived(o) {
    for (let i = 0; i < 60 && !(current === o || (o.twin && current === o.twin)); i++) await sleep(100);
    return current === o || (o.twin && current === o.twin);
  }
  function site(key) {
    const s = sites[key];
    if (!s) return false;
    leaveSim();
    if (mode === "failure") clearFail();
    select(s);
    return true;
  }
  function device(name) {
    const d = devs[name];
    if (!d) return false;
    leaveSim();
    if (mode === "failure") return runFailure(d), true; // the search picks the device to fail
    RISK.show({ key: name });
    return true;
  }
  async function port(name, p) {
    const d = devs[name];
    if (!d) return false;
    leaveSim();
    RISK.show({ key: name });
    if (!(await arrived(d))) return true;
    const i = d.ports.findIndex((x) => String(x.p) === p);
    if (i >= 0) highlightPort(d, i);
    return true;
  }
  function host(key) {
    if (!endpoint(key)) return false; // a virtual machine has no place in the picture
    leaveSim();
    RISK.show({ key });
    return true;
  }
  function view(v, q) {
    if (v === "sim") return PKT.open(), true;
    if (v !== "failure" && v !== "flows") return false;
    leaveSim();
    if (v === "failure") {
      showFailHome();
      if (devs[q.get("dev")]) runFailure(devs[q.get("dev")]);
      return true;
    }
    const from = q.get("site");
    if (PATH_SITES.includes(from)) {
      pathSel.a = from;
      if (pathSel.b === from) pathSel.b = from === "DC-ISMAILIA" ? "DC-PORTSAID" : "DC-ISMAILIA";
    }
    setMode("logical");
    showFlows();
    return true;
  }
  /* a result of the search: true when it was shown here, false sends the browser to its page */
  function hit(h) {
    const r = h.ref;
    if (r && r.port) return port(r.dev, r.port), !!devs[r.dev];
    if (r && r.dev) return device(r.dev);
    if (r && r.host) return host(r.host);
    if (r && r.site) return site(r.site);
    const u = new URL(h.href, location.href);
    return u.pathname === "/3d/" && view(u.searchParams.get("view"), u.searchParams);
  }

  const q = new URLSearchParams(location.search),
    v = q.get("view"),
    clean = () => history.replaceState(null, "", "/3d/");
  if (v === "failure" || v === "flows") setTimeout(() => (view(v, q), clean()), 600);
  else if (q.get("dev") || q.get("host"))
    setTimeout(() => {
      if (q.get("port")) port(q.get("dev"), q.get("port"));
      else q.get("dev") ? device(q.get("dev")) : host(q.get("host"));
      clean();
    }, 900);
  return { hit, site, device, port, host, view };
})();
window.OPEN3D = OPEN3D;
