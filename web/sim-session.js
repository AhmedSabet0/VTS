/* The console's change set, held for one browser tab and nowhere else.

   The console on a device writes to a change set instead of to a device. That set is the whole
   record of the simulation: it is kept in this tab's session storage, which dies with the tab,
   and a plain reload starts again from the live design. Nothing is sent anywhere to be kept:
   every view posts the set with its request and gets the evaluated overlay back.

   Shared by the 3D chart (/3d/) and the 2D map (/), so the simulation follows the tab from one
   view to the other. Both pages load this file. */
const SIMSTORE = (() => {
  const KEY = "nettwin.sim.v1";
  const LIMIT = 4000; // a guard, not a quota: the server rejects a bigger set as well

  /* A reload is a fresh start. The browser says how the page was reached, and only a link or a
     typed address keeps what the previous view left behind. */
  function navType() {
    try {
      const e = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
      if (e && e.type) return e.type;
      if (performance.navigation) return performance.navigation.type === 1 ? "reload" : "navigate";
    } catch (err) {}
    return "navigate";
  }
  let fresh = navType() === "reload";
  if (fresh) {
    try {
      sessionStorage.removeItem(KEY);
    } catch (e) {}
  }

  function rows() {
    if (fresh) return [];
    try {
      const j = JSON.parse(sessionStorage.getItem(KEY) || "[]");
      return Array.isArray(j) ? j.filter((r) => r && r.device && r.iface && r.op) : [];
    } catch (e) {
      return [];
    }
  }

  function put(list) {
    const rows = (list || []).slice(0, LIMIT);
    try {
      if (rows.length) sessionStorage.setItem(KEY, JSON.stringify(rows));
      else sessionStorage.removeItem(KEY);
    } catch (e) {
      /* storage full or blocked: the set still works in this page, it just cannot follow the
         tab to another view */
    }
  }

  /* what the 3D console changed that the server has no word for: routes, VLANs, host names */
  const MORE = KEY + ".more";
  if (fresh)
    try {
      sessionStorage.removeItem(MORE);
    } catch (e) {}
  function extra() {
    if (fresh) return {};
    try {
      const j = JSON.parse(sessionStorage.getItem(MORE) || "{}");
      return j && typeof j === "object" && !Array.isArray(j) ? j : {};
    } catch (e) {
      return {};
    }
  }
  function putExtra(o) {
    try {
      if (Object.keys(o).length) sessionStorage.setItem(MORE, JSON.stringify(o));
      else sessionStorage.removeItem(MORE);
    } catch (e) {}
  }

  function clear() {
    put([]);
    putExtra({});
  }

  /* one entry of the set: the value it replaces is kept so the report can say what the last
     command alone did */
  let seq = 0;
  function row(device, iface, op, value, prev) {
    seq += 1;
    return {
      id: Date.now() * 100 + (seq % 100),
      device,
      iface,
      op,
      value,
      prev: prev === undefined ? null : prev,
      ts: new Date().toISOString(),
    };
  }

  return { KEY, rows, put, extra, putExtra, clear, row, navType, isFresh: () => fresh };
})();
