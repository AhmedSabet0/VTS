/* Sites rail and search box */
"use strict";

/* ---------------------------------------------------------------- left rail + search */
// the small text on the right of each site: device + host counts
function railNote(k) {
  const s = sites[k];
  if (s.ghost) return "n/a";
  if (k === "X-T6") return "external";
  const count = s.devices.filter((d) => d.kind !== "ctrl").length + "+" + s.endpoints.length;
  if (LSITE[k] && s.grp.startsWith("Radar")) return "Cat " + LSITE[k].cat + " · " + count;
  return count;
}
(function rail() {
  const box = $("#sites");
  let grp = "";
  const order = [
    "DC-ISMAILIA",
    "DC-PORTSAID",
    "DC-SUEZ",
    "CC-ISMAILIA",
    "BR-MARINA",
    "BR-GOV",
    "X-T6",
    "X-SSB",
    "X-ADM",
  ].concat(EAST);
  for (const k of order) {
    const s = sites[k];
    if (s.grp !== grp) {
      grp = s.grp;
      box.insertAdjacentHTML("beforeend", `<div class="grp">${esc(grp)}</div>`);
    }
    box.insertAdjacentHTML(
      "beforeend",
      `<button type="button" data-site="${k}" style="--c:${css(s.c)}"><i></i><span>${esc(s.title)}</span><small>${railNote(k)}</small></button>`
    );
  }
  box.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (b) select(sites[b.dataset.site]);
  });
  $("#menuBtn").addEventListener("click", () => $("#rail").classList.toggle("open"));
})();
const index = [];
for (const n in devs) {
  const d = devs[n];
  index.push({
    o: d,
    name: d.name,
    ip: d.ip || "",
    sub: d.site.title,
    hay: (d.name + " " + (d.ip || "")).toLowerCase(),
  });
}
for (const e of eps)
  index.push({
    o: e,
    name: e.name,
    ip: e.ip || "",
    sub: e.site.title + (e.vlan != null ? " · VLAN " + e.vlan : ""),
    hay: (
      e.name +
      " " +
      (e.ip || "") +
      " vlan" +
      e.vlan +
      " vlan " +
      e.vlan +
      " " +
      e.conns.map((c) => (c.port.knc || "") + " " + (c.port.label || "")).join(" ") +
      " " +
      ((e.rec && e.rec.comp) || "")
    ).toLowerCase(),
  });
for (const k in sites)
  index.push({
    o: sites[k],
    name: sites[k].title,
    ip: "",
    sub: "Site",
    hay: (sites[k].title + " " + k).toLowerCase(),
  });
const q = $("#q"),
  res = $("#results");
let found = [];
function runSearch() {
  const v = q.value.trim().toLowerCase();
  if (!v) {
    res.style.display = "none";
    return;
  }
  const terms = v.split(/\s+/);
  found = index
    .filter((x) => terms.every((t) => x.hay.includes(t)))
    .sort(
      (a, b) =>
        (a.name.toLowerCase().indexOf(terms[0]) >>> 0) -
        (b.name.toLowerCase().indexOf(terms[0]) >>> 0)
    )
    .slice(0, 14);
  res.innerHTML = found.length
    ? found
        .map(
          (x, i) =>
            `<button type="button" data-i="${i}"><b>${esc(x.name)}</b><span>${esc(x.sub)}</span><code>${esc(x.ip)}</code></button>`
        )
        .join("")
    : `<button type="button" disabled><span>Nothing matches “${esc(q.value)}”. Try part of a name or an IP.</span></button>`;
  res.style.display = "block";
}
q.addEventListener("input", runSearch);
q.addEventListener("focus", runSearch);
q.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && found[0]) {
    select(found[0].o);
    q.blur();
  }
  if (ev.key === "Escape") {
    res.style.display = "none";
    q.blur();
  }
});
res.addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-i]");
  if (b) {
    select(found[+b.dataset.i].o);
  }
});
document.addEventListener("pointerdown", (ev) => {
  if (!ev.target.closest("#search")) res.style.display = "none";
});

let backupOn = false;
$("#tBackup").addEventListener("click", (ev) => {
  backupOn = !backupOn;
  backupGroup.visible = backupOn && mode === "physical";
  ev.currentTarget.setAttribute("aria-pressed", backupOn);
});
document.querySelectorAll("[data-mode]").forEach((b) =>
  b.addEventListener("click", () => {
    const m = b.dataset.mode;
    if (m === "failure") return showFailHome();
    const keep = current && current.net ? current : null,
      site = current && current.devices;
    stopFlow();
    setMode(m);
    if (keep) select(keep, { stay: true });
    else if (!site) closePanel();
  })
);
$("#bFlows").addEventListener("click", showFlows);
document.addEventListener("keydown", (ev) => {
  if (ev.target && ev.target.closest && ev.target.closest("#term")) return; // typing in the console
  if (ev.key === "Escape" && document.activeElement !== q) closePanel();
  if (ev.key === "/" && document.activeElement !== q) {
    ev.preventDefault();
    q.focus();
  }
});
