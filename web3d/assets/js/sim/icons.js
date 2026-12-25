/* Symbols of the packet simulator, drawn on a 48 x 40 box around 0,0. Colours come from CSS. */
"use strict";
const SIMICON = (() => {
  /* a rack unit seen a little from above: the lid with its symbol, the front with its ports.
     b body, f front, d port, g lamp, l symbol line, s shaded side, k dark glass */
  const unit = (h, mark, front) =>
    `<path class="b" d="M-18-13H18L23 ${-h + 13}H-23Z"/><rect class="f" x="-23" y="${-h + 13}" width="46" height="${h}" rx="1"/><g transform="translate(0 ${(-h - 0) / 2}) scale(1 .62)">${mark}</g>${front}`;
  const ports = (y, n, x, w) => Array.from({ length: n }, (_, i) => `<rect class="d" x="${x + i * w}" y="${y}" width="${w - 0.9}" height="2.7"/>`).join("");
  const lamps = (y) => `<circle class="g" cx="-19.6" cy="${y}" r="1"/><circle class="g" cx="-19.6" cy="${y + 3.4}" r="1"/>`;
  const swap = `<path class="l" d="M-2-6H12M9-9 12-6 9-3M2 0H-12M-9-3-12 0-9 3M-2 6H12M9 3 12 6 9 9"/>`;
  const I = {
    router: unit(12, `<ellipse class="l" rx="13" ry="10.5"/><path class="l" d="M-9.5 0H-3M-5-2.4-2.8 0-5 2.4M9.5 0H3M5-2.4 2.8 0 5 2.4M0-3V-8M-2-6 0-8.2 2-6M0 3V8M-2 6 0 8.2 2 6"/>`, lamps(4.6) + ports(4.2, 4, 3, 4.4) + ports(8, 4, 3, 4.4) + `<path class="v" d="M-15 5H-3M-15 7.5H-3M-15 10H-3"/>`),
    asw: unit(10, swap, lamps(5.6) + ports(5.2, 9, -16, 3.7) + ports(8.9, 9, -16, 3.7)),
    usw: unit(10, swap, lamps(5.6) + ports(5.2, 6, -16, 3.7) + ports(8.9, 6, -16, 3.7) + `<rect class="d" x="9" y="5.2" width="5.4" height="6.4"/><rect class="d" x="15.4" y="5.2" width="5.4" height="6.4"/>`),
    fw: unit(11, `<path class="l" d="M0-10.5Q5-7 9.5-7 10 5 0 11-10 5-9.5-7-5-7 0-10.5ZM-9-1.5H9M-6.5 4.5H6.5M0-1.5V4.5"/>`, lamps(4.8) + ports(4.4, 7, -16, 3.7) + ports(8.2, 7, -16, 3.7) + `<path class="v" d="M12.5 5H20M12.5 7.6H20M12.5 10.2H20"/>`),
    server: `<path class="s" d="M6-16 12-13V13L6 16Z"/><rect class="b" x="-11" y="-16" width="17" height="32" rx="1.5"/><rect class="k" x="-8.5" y="-13" width="12" height="4"/><rect class="k" x="-8.5" y="-7.5" width="12" height="4"/><path class="l" d="M-8 6H3M-8 9H3"/><circle class="g" cx="-7" cy="1" r="1.6"/>`,
    pc: `<path class="s" d="M-8 14H8L6 10H-6ZM-2 6H2V11H-2Z"/><rect class="b" x="-17" y="-15" width="34" height="22" rx="2"/><rect class="k" x="-14.5" y="-12.5" width="29" height="17"/><path class="w" d="M-11-9H1M-11-5.5H6M-11-2H-3"/>`,
    camera: `<path class="s" d="M-6 4H-2V13H-6ZM-13 12H-1V15H-13Z"/><path class="s" d="M-17-10H13L15-7H-17Z"/><rect class="b" x="-16" y="-7" width="27" height="12" rx="2"/><circle class="k" cx="11" cy="-1" r="5.4"/><circle class="w2" cx="11" cy="-1" r="2.2"/>`,
    printer: `<path class="s" d="M-9-14H9V-6H-9Z"/><rect class="b" x="-16" y="-7" width="32" height="15" rx="2"/><rect class="k" x="-10" y="1" width="20" height="3"/><path class="b" d="M-9 4H9L11 13H-11Z"/><circle class="g" cx="12" cy="-3.5" r="1.4"/>`,
    clock: `<rect class="b" x="-19" y="-10" width="38" height="19" rx="2"/><rect class="k" x="-16.5" y="-7.5" width="33" height="14"/><path class="r" d="M-12.5-4.5V4M-6-4.5H-9.5V0H-6V4H-9.5M6-4.5H9.5V4H6ZM13.5-4.5V4M-.5-2.4V-1.6M-.5 1.6V2.4"/>`,
    radar: `<path class="s" d="M-6 14H6L4 0H-4Z"/><rect class="b" x="-20" y="-10" width="40" height="8" rx="1.5"/><rect class="k" x="-17.5" y="-7.6" width="35" height="3.2"/><path class="l" d="M-9 15H9"/>`,
    power: `<path class="s" d="M8-15 13-12V13L8 15Z"/><rect class="b" x="-13" y="-15" width="21" height="30" rx="1.5"/><rect class="k" x="-10" y="-12" width="15" height="7"/><path class="gl" d="M-8-8.5H1"/><path class="l" d="M-1-1-5.5 5H0L-4 11"/>`,
    storage: `<path class="s" d="M-15-13H15L18-9H-18Z"/><rect class="b" x="-18" y="-9" width="36" height="21" rx="1.5"/>${[0, 1, 2, 3, 4, 5].map((i) => `<rect class="k" x="${-15.6 + i * 5.3}" y="-6.5" width="4.4" height="16"/><circle class="g" cx="${-13.4 + i * 5.3}" cy="7" r=".9"/>`).join("")}`,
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
