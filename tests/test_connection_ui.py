"""The connection test of the packet simulator: breaks the simulated network one way at a time and
checks that the panel names the right device, the right reason and, where there is one, the fix.

    pip install playwright && playwright install chromium
    DEMO_MODE=1 ADMIN_PASSWORD=admin12345 python -m uvicorn app.main:app --port 8080 &
    python tests/test_connection_ui.py [http://127.0.0.1:8080] [path to a Chrome binary]
"""

import sys

from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080"
CHROME = sys.argv[2] if len(sys.argv) > 2 else None

CHECKS = r"""
async () => {
  const W = (t) => new Promise((r) => setTimeout(r, t)), out = [];
  const T = (n, c, x) => out.push((c ? "ok   " : "FAIL ") + n + (c ? "" : " -> " + JSON.stringify(x)));
  const $ = (s) => document.querySelector(s), net = () => PKT.net(), it = PKT.items(), g = (x) => net().nodes.get(x);
  const SH = "10.1.107.3", IL = "10.1.1.20", ILN = "DC-ISMAILIA/VTS-ILO-IS01", CE = "BR-SHALOFA-CE01", SW = "BR-SHALOFA-SW01", FW = "DC-ISMAILIA01-FW01";
  PKT.setRunMode("rt");
  const go = async (a, b, app, port) => {
    $("#pba").value = a; $("#pbb").value = b; $("#pbApp").value = app || "PING"; $("#pbApp").dispatchEvent(new Event("change")); if (port != null) $("#pbPort").value = port;
    $("#pbForm").requestSubmit(); await W(10);
    const R = PROBE.result(), v = $(".pb-v");
    return { err: $("#pbErr").hidden ? "" : $("#pbErr").textContent, ok: !!R && !R.fail, at: R && R.fail ? R.fail.at : null, code: R ? R.f.code : null, leg: R && R.fail ? R.fail.leg : null, cause: R && R.why ? R.why.cause : null, fix: ((R && R.why && R.why.fix) || []).join(" / "), fixOn: R && R.why ? R.why.fixOn : null, cmds: ((R && R.why && R.why.cmds) || []).join(" / "), text: v ? v.textContent : "", steps: R ? R.legs.map((l) => l.length) : [] };
  };
  const cli = async (d, ...l) => { for (const x of ["end", "enable", "conf t", ...l, "end"]) SIMX.run(d, x); SIMX.close(); await W(450); };
  const power = (...l) => { PKT.setTool("power"); for (const x of l) PKT.clickItem(it.get(x)); PKT.setTool("select"); };
  const has = (r, re) => re.test(r.text);
  let r;

  /* it works */
  r = await go(SH, IL); T("a branch reaches the data centre, 10 steps each way", r.ok && r.steps.join() === "11,10" && has(r, /VTS-RIU-SH01 reaches VTS-ILO-IS01/) && has(r, /MPLS/), r);
  T("  the firewall is named as not known, not as permitted for sure", /DC-ISMAILIA01-FW01 may block it/.test($(".pb-n").textContent), $("#pbRes").textContent.slice(0, 300));
  T("  the drawing numbers the way and dims the rest", document.querySelectorAll("#smSvg.way .wn").length >= 8 && document.querySelectorAll("#smSvg .nd.stop").length === 0, document.querySelectorAll("#smSvg .wn").length);
  T("  the address bar has the test", /from=10\.1\.107\.3&to=10\.1\.1\.20/.test(location.search), location.search);
  r = await go("VTS-RIU-SH01", "VTS-SF-IS01"); T("names work as well as addresses", r.ok && $("#pbb").value === "10.1.1.24", [r, $("#pbb").value]);
  r = await go(IL, "10.1.1.24"); T("inside one VLAN: two steps, no SD-WAN", r.ok && r.steps[0] === 3 && has(r, /inside the site/), r);
  r = await go("10.1.107.254", IL); T("from the address of a router interface", r.ok && has(r, /BR-SHALOFA-CE01 reaches/), r);
  r = await go(SH, IL, "TCP", "8080"); T("a TCP port: gets there and back, the service is not promised", r.ok && has(r, /TCP 8080 gets there and back/) && has(r, /not in the design/), r);
  r = await go(SH, "100.126.0.1"); T("an address two routers have is called out", r.ok && has(r, /BR-RASELESH01-CE01 and DC-ISMAILIA01-CE01 have 100\.126\.0\.1/), r);

  /* what was typed */
  r = await go("10.1.300.1", IL); T("not an address", /not an IPv4 address/.test(r.err) && !$(".pb-v"), r);
  r = await go("10.1.107.77", IL); T("a source nobody has offers a neighbour", /nothing in the design has 10\.1\.107\.77/.test(r.err) && !!$("[data-use]"), r);
  $("[data-use]").click(); await W(20); T("  and the offer works", PROBE.result() && !PROBE.result().fail);
  r = await go(SH, SH); T("source and destination the same", /same address/.test(r.err), r);
  r = await go(SH, IL, "TCP", "70000"); T("a port that cannot be", /1 to 65535/.test(r.err), r);

  /* layer 3 */
  r = await go(SH, "172.31.9.9"); T("a network nobody has: stops at the first router", r.at === CE && r.code === "noroute" && has(r, /No device in the design has a network/) && /show ip route vrf 1 172\.31\.9\.9/.test(r.cmds), r);
  r = await go(SH, "10.1.1.222"); T("a free address: stops where its network is", r.at === FW && r.code === "arp" && has(r, /Nothing in the port mapping or the IP list/), r);
  await cli(CE, "no ip route 0.0.0.0 0.0.0.0 100.64.96.2", "no ip route 0.0.0.0 0.0.0.0 100.64.97.2");
  r = await go(SH, IL); T("routes removed from the branch router: it is named, with the tunnels it loses", r.at === CE && r.code === "noroute" && has(r, /no SD-WAN tunnel/) && has(r, /MPLS: BR-SHALOFA-CE01 has no route in VPN 0/) && /ip route 0\.0\.0\.0 0\.0\.0\.0 100\.64\.97\.2/.test(r.fix), r);
  r = await go(IL, SH); T("  from the other side: stops at the firewall, the cause is still that router", r.at === FW && r.cause === CE && r.fixOn === CE, r);
  await W(700); r = await go(SH, IL); T("  a removed route stays removed", !r.ok, r);
  $("[data-do=fix]").click(); await W(700); T("  the fix, tried here, brings it back", PROBE.result() && !PROBE.result().fail, $("#pbRes").textContent.slice(0, 200));
  await SIMX.reset(); await W(300);
  await cli(CE, "interface GigabitEthernet0/0/0", "shutdown", "interface GigabitEthernet0/0/1", "shutdown");
  r = await go(SH, IL); T("both WAN ports shut", r.at === CE && has(r, /G0\/0\/0 of BR-SHALOFA-CE01 is down \(shut in the configuration\)/), r);
  await SIMX.reset(); await W(300);
  power("DC-ISMAILIA01-CE01", "DC-ISMAILIA01-CE02"); r = await go(SH, IL); T("both routers of the data centre off", r.at === CE && r.cause === "DC-ISMAILIA01-CE01" && has(r, /are down: they were switched off here/), r); power("DC-ISMAILIA01-CE01", "DC-ISMAILIA01-CE02");
  const H = g(ILN), gw = H.routes; H.routes = []; net().converge();
  r = await go(SH, IL); T("the far host has no gateway: it arrived, the answer is lost", r.at === ILN && r.code === "nogw" && has(r, /did arrive at VTS-ILO-IS01/), r); H.routes = gw; net().converge();

  /* layer 2 */
  await cli(SW, "interface GigabitEthernet0/3", "switchport access vlan 999");
  r = await go(SH, IL); T("the port of the host in the wrong VLAN: the switch port is named", r.code === "arp" && r.cause === SW && has(r, /G0\/3 of BR-SHALOFA-SW01 is in the wrong VLAN/) && /switchport access vlan 102/.test(r.fix), r);
  T("  and the switch is marked red", !![...document.querySelectorAll("#smSvg .nd.stop")].length, 0);
  r = await go(IL, SH); T("  the same from the other side", r.at === CE && r.cause === SW && /switchport access vlan 102/.test(r.fix), r);
  await SIMX.reset(); await W(300);
  await cli(SW, "interface GigabitEthernet0/1", "switchport trunk allowed vlan remove 102");
  r = await go(SH, IL); T("the VLAN taken off the trunk", r.cause === SW && has(r, /VLAN 102 is not allowed on G0\/1 of BR-SHALOFA-SW01/) && /trunk allowed vlan add 102/.test(r.fix), r);
  $("[data-do=fix]").click(); await W(700); T("  the fix, tried here, brings it back", PROBE.result() && !PROBE.result().fail, $("#pbRes").textContent.slice(0, 200));
  await SIMX.reset(); await W(300);

  /* layer 1 */
  await cli(SW, "interface GigabitEthernet0/3", "shutdown"); r = await go(SH, IL); T("the port of the host shut", r.code === "nogw" && has(r, /Port G0\/3 of BR-SHALOFA-SW01 is shut down/), r); await SIMX.reset(); await W(300);
  const cb = [...net().cables.values()].find((c) => !c.backup && JSON.stringify([c.a, c.b]).includes("BR-SHALOFA/VTS-RIU-SH01"));
  PKT.ST.cut.add(cb.id); PKT.changed(); r = await go(SH, IL); T("its cable cut", has(r, /cable from Eth1 to BR-SHALOFA-SW01 G0\/3 was cut/), r);
  r = await go(IL, SH); T("  from the other side", r.at === CE && has(r, /VTS-RIU-SH01 has that address, but it has no link/), r);
  T("  the note on the drawing says so", /1 cable cut/.test($("#smChg").textContent) && !$("#smChg").hidden, $("#smChg").textContent);
  $("#smChg button").click(); await W(200); T("  Undo puts it back and the open test follows", $("#smChg").hidden && PROBE.result() && !PROBE.result().fail, $("#pbRes").textContent.slice(0, 200));
  power(ILN); r = await go(SH, IL); T("the destination switched off", r.at === FW && r.cause === ILN && has(r, /VTS-ILO-IS01 has that address and is down/), r); power(ILN);
  power(CE); r = await go(SH, IL); T("the branch router off: the host gets no answer from its gateway", r.at === "BR-SHALOFA/VTS-RIU-SH01" && r.cause === CE, r); power(CE);

  /* layer 4 */
  SIMRULES.set("DC-ISMAILIA", { def: "permit", rules: [{ id: 1, src: "10.1.107.0/24", dst: "100", svc: "RDP", action: "deny" }] }); PKT.rebuild(true);
  r = await go(SH, IL, "RDP"); T("a firewall rule blocks RDP: the firewall and the rule are named", r.at === FW && r.code === "policy" && has(r, /policy 1 denies/) && /diagnose debug flow filter saddr 10\.1\.107\.3/.test(r.cmds), r);
  r = await go(SH, IL, "HTTPS"); T("  HTTPS still passes", r.ok, r);
  SIMRULES.set("DC-ISMAILIA", { def: "deny", rules: [] }); PKT.rebuild(true);
  r = await go(SH, IL); T("no rule matches and the rest is denied", r.at === FW && r.code === "policy" && has(r, /When no rule matches/) && has(r, /SD-WAN tunnel itself/), r); SIMRULES.clear(); PKT.rebuild(true);
  PKT.ST.closed.set(ILN, new Set(["3389"])); PKT.rebuild(true); r = await go(SH, IL, "RDP"); T("a closed port: the network is fine, the host refuses", r.code === "refused" && has(r, /refuses TCP 3389/) && has(r, /network carries it there and back/), r); PKT.ST.closed.delete(ILN); PKT.rebuild(true);

  /* the monitor sees it down */
  const LV = window.__live.LV, live = LV.st, c = JSON.parse(JSON.stringify(live)); c.devices[CE].status = "down"; LV.st = c; PKT.liveChanged();
  r = await go(SH, IL); T("a router the monitor sees down stops the test, and it says who said so", r.cause === CE && has(r, /NetTwin sees it down on the real network now/), r); LV.st = live; PKT.liveChanged();
  T("  up again: the open test follows by itself", PROBE.result() && !PROBE.result().fail);

  /* the panel */
  PKT.setRunMode("sim"); PKT.ST.speed = 4; r = await go(SH, IL); document.querySelector(".pb-h .hp[data-hop]").click(); await W(50);
  T("a step opens on the configuration it uses", /IP address\s+10\.1\.107\.3/.test($(".hd2 pre").textContent) && /Gateway\s+10\.1\.107\.254/.test($(".hd2 pre").textContent), $(".hd2") && $(".hd2").textContent);
  document.querySelectorAll(".pb-h .hp")[1].click(); await W(50); T("  the switch: its two ports as in show running-config", /interface GigabitEthernet0\/3/.test($(".hd2 pre").textContent) && /switchport access vlan 102/.test($(".hd2 pre").textContent) && /interface GigabitEthernet0\/1/.test($(".hd2 pre").textContent), $(".hd2 pre").textContent);
  document.querySelectorAll(".lg")[1].click(); await W(30); T("the way back opens", document.querySelectorAll(".pb-h[data-leg='1'] li").length === 10, document.querySelectorAll(".pb-h li").length);
  document.querySelector("[data-ask=a]").click(); PKT.clickItem(it.get(ILN)); T("a source picked on the drawing", $("#pba").value === IL, $("#pba").value); PROBE.stopAsking();
  WIN.device(it.get("BR-SHALOFA/VTS-RIU-SH01")); $(".w-dev [data-a=to]").click(); await W(30); T("Test to here, from the window of a device", $("#pbb").value === SH && PROBE.result() && !PROBE.result().fail, $("#pbb").value);
  $("#pbSwap").click(); await W(30); T("swap tests the other way", $("#pba").value === SH && $("#pbb").value === IL && PROBE.result() && !PROBE.result().fail);
  /* one check while another is still playing */
  PKT.ST.speed = 3; go(SH, IL); await W(400); r = await go(IL, SH); PKT.ST.speed = 4; await W(6500); T("a new check takes over from one that plays", PKT.ST.cursor >= 20 && !PKT.ST.playing, [PKT.ST.cursor, PKT.ST.playing]);
  $("[data-do=clear]").click(); T("Clear empties the drawing and the panel", !document.querySelector("#smSvg.way") && !$("#pbRes").textContent);
  return out.join("\n");
}
"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--use-gl=swiftshader",
                                                        "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
    page = b.new_page(viewport={"width": 1440, "height": 860})
    errors, extra = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    ready = "typeof PKT !== 'undefined' && PKT.isOpen() && window.__live && window.__live.LV.st"
    page.request.post(URL + "/api/login", data={"username": "admin", "password": "admin12345"})
    page.goto(URL + "/3d/?view=sim")
    page.wait_for_function(ready)
    page.wait_for_timeout(500)
    out = page.evaluate(CHECKS)

    def T(name, ok, got=None):
        extra.append(("ok   " if ok else "FAIL ") + name + ("" if ok else f" -> {got!r}"))

    # a link with the test in it, and the pages that lead here
    page.goto(URL + "/3d/?view=sim&from=10.1.107.3&to=10.1.1.20&with=TCP:8443")
    page.wait_for_selector(".pb-v")
    T("a link carries the whole test", "TCP 8443 gets there and back" in page.inner_text(".pb-v"), page.inner_text(".pb-v"))
    page.goto(URL + "/#/host/" + page.evaluate("fetch('/api/hosts').then(r=>r.json()).then(l=>encodeURIComponent(l.find(h=>h.key.startsWith('VTS-RIU-SH01')).key))"))
    page.wait_for_selector("#hostPage")
    href = page.get_attribute("a:has-text('Test a connection from it')", "href")
    page.goto(URL + href)
    page.wait_for_function(ready)
    page.wait_for_timeout(400)
    T("from the page of a host", page.input_value("#pba") == "10.1.107.3", href)

    # typing with the keyboard only
    page.fill("#pbb", "")
    page.type("#pbb", "VTS-ILO-IS0")
    page.keyboard.press("Enter")
    T("a name typed is completed from the list", page.input_value("#pbb") == "10.1.1.20", page.input_value("#pbb"))
    page.keyboard.press("Enter")
    page.wait_for_selector(".pb-v")
    T("Enter runs the check", "reaches VTS-ILO-IS01" in page.inner_text(".pb-v"))

    # it fits
    for w, h in ((1279, 665), (1920, 1000), (1024, 700), (390, 844)):
        page.set_viewport_size({"width": w, "height": h})
        page.wait_for_timeout(250)
        wide = page.evaluate("""() => { const s = document.querySelector('#sim'), b = document.querySelector('.sm-left').getBoundingClientRect();
          const cut = [...document.querySelectorAll('.sm-left button, .sm-left input, .sm-left select')].filter((e) => e.offsetParent && !e.closest('pre')).filter((e) => { const r = e.getBoundingClientRect(); return r.right > b.right + 1 || r.left < b.left - 1; }).map((e) => e.id || e.textContent.slice(0, 20));
          return { over: s.scrollWidth - s.clientWidth, cut, bar: document.querySelector('.sm-top').getBoundingClientRect().height }; }""")
        T(f"{w} px: nothing sticks out", wide["over"] <= 1 and not wide["cut"], wide)
    b.close()
print(out + "\n" + "\n".join(extra))
print("page errors:", errors or "none")
sys.exit(1 if errors or "FAIL" in out + "".join(extra) else 0)
