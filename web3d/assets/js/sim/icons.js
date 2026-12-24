/* Symbols of the packet simulator, drawn on a 48 x 40 box around 0,0. Colours come from CSS. */
"use strict";
const SIMICON = (() => {
  const chassis = (h) => `<rect class="b" x="-23" y="${-h / 2}" width="46" height="${h}" rx="3"/>`;
  const dots = (y, n, w) => Array.from({ length: n }, (_, i) => `<rect class="d" x="${-w / 2 + (i * w) / n + 0.8}" y="${y}" width="${w / n - 1.6}" height="4"/>`).join("");
  const I = {
    router: `<path class="b" d="M-14-17H14L23 0 14 17H-14L-23 0Z"/><path class="l" d="M-12-5H4M-1-10 5-5-1 0M12 5H-4M1 0-5 5 1 10"/>`,
    asw: chassis(20) + dots(-5, 8, 40) + dots(1.5, 8, 40),
    usw: chassis(20) + dots(-5, 6, 28) + `<path class="l" d="M14-5 19 0 14 5"/>` + dots(1.5, 6, 28),
    fw: `<rect class="b" x="-20" y="-15" width="40" height="30" rx="2"/><path class="l" d="M-20-5H20M-20 5H20M-6-15V-5M8-15V-5M-13-5V5M1-5V5M14-5V5M-6 5V15M8 5V15"/>`,
    server: `<rect class="b" x="-11" y="-16" width="22" height="32" rx="2"/><path class="l" d="M-6-10H6M-6-4H6"/><circle class="d" cx="0" cy="9" r="2.2"/>`,
    pc: `<rect class="b" x="-16" y="-14" width="32" height="21" rx="2"/><path class="l" d="M-7 14H7M0 7V14"/>`,
    camera: `<rect class="b" x="-16" y="-9" width="22" height="14" rx="2"/><path class="b" d="M6-5 15-9V5L6 1Z"/><path class="l" d="M-6 5V13H-13"/>`,
    printer: `<rect class="b" x="-15" y="-6" width="30" height="15" rx="2"/><path class="l" d="M-9-6V-14H9V-6M-9 4H9V13H-9Z"/>`,
    clock: `<circle class="b" r="14"/><path class="l" d="M0-8V0L6 4"/>`,
    radar: `<path class="b" d="M-14-12Q14-14 12 12L-2 3Z"/><path class="l" d="M-1 4-7 15H7L2 5"/>`,
    power: `<rect class="b" x="-14" y="-12" width="28" height="24" rx="2"/><path class="l" d="M2-8-4 1H4L-2 9"/>`,
    storage: `<path class="b" d="M-13-10V10Q0 17 13 10V-10"/><ellipse class="b" cy="-10" rx="13" ry="5"/><path class="l" d="M-13 0Q0 7 13 0"/>`,
    cloud: `<path class="b" d="M-14 10A9 9 0 0 1-13-7 11 11 0 0 1 8-9 9 9 0 0 1 14 10Z"/>`,
  };
  /* what a host is, from its name and its role in the port mapping */
  function hostKind(name, role) {
    const t = `${name} ${role || ""}`;
    if (/CCTV|camera/i.test(name)) return "camera";
    if (/PRT|printer/i.test(t)) return "printer";
    if (/CLK|clock|NTP/i.test(name)) return "clock";
    if (/radar trans|RIU/i.test(name)) return "radar";
    if (/UPS|RPS/i.test(name)) return "power";
    if (/MSA|SAN/.test(name)) return "storage";
    if (/-SW\b|External/i.test(name)) return "cloud";
    if (/TD-|WS-|WS$|MT-|WT-|PC|laptop|CS0/i.test(name)) return "pc";
    return "server";
  }
  return { svg: (k) => I[k] || I.server, hostKind };
})();
