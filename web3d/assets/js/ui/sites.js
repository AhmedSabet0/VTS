/* The list of sites on the left, and the buttons that switch the view. The search box is web/net.js. */
"use strict";

/* ---------------------------------------------------------------- left rail */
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
  if (ev.key === "Escape") closePanel();
});
