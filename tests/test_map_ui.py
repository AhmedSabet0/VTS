"""Drives the map and the pages in a real browser, in demo mode.

    pip install playwright && playwright install chromium
    DEMO_MODE=1 ADMIN_PASSWORD=admin12345 python -m uvicorn app.main:app --port 8080 &
    python tests/test_map_ui.py [http://127.0.0.1:8080] [path to a Chrome binary]
"""

import sys

from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080"
CHROME = sys.argv[2] if len(sys.argv) > 2 else None
FAILED = []


LINKS = r"""
(() => {
  const out = { bad: [] }, near = (a, b) => a.distanceTo(b) < 0.2;
  // what the port mapping says, row by row
  let act = 0, bk = 0, prim = 0, drawn = 0, spareOk = 0; const noPrim = [];
  for (const S of DATA.sites) for (const D of S.devices) for (const r of D.ports) {
    if (r.st !== "Active" && r.st !== "Backup") continue;
    const d = devs[D.name], p = d.ports.find((x) => x.p === r.p);
    if (!p) { out.bad.push(["port missing", D.name, r.p]); continue; }
    if (!r.dst || r.dst === "—") continue;
    if (r.st === "Active") {
      act++;
      if (p._link) {
        const L = p._link, far = [L.a, L.b].find((x) => x !== d), farP = L.a === d ? L.pb : L.pa;
        if (L.backup) out.bad.push(["active drawn as backup", D.name, r.p]);
        const want = devs[r.dst] || (/Terminal 6/.test(r.dst) && devs["Terminal 6"]);
        if (far !== want) out.bad.push(["wrong far device", D.name, r.p, far && far.name, r.dst]);
        if (String(farP || "").replace(" (SFP)", "") !== String(r.dp || "").replace(" (SFP)", "")) out.bad.push(["wrong far port", D.name, r.p, farP, r.dp]);
        if (!L.inter) {
          const c = L.cable; if (!c) { out.bad.push(["no cable", D.name, r.p]); continue; }
          const ea = DEVICE.mouth(c.a, c.pa).add(c.a.pos), eb = DEVICE.mouth(c.b, c.pb).add(c.b.pos);
          if (!near(c.pts[0], ea) || !near(c.pts[c.pts.length - 1], eb)) out.bad.push(["cable misses its port", D.name, r.p, c.pts[0].distanceTo(ea), c.pts[c.pts.length - 1].distanceTo(eb)]);
          if (![c.pa, c.pb].includes(p)) out.bad.push(["cable of another port", D.name, r.p]);
        } else {
          const a = L.curve.getPoint(0), b = L.curve.getPoint(1);
          if (a.distanceTo(L.a.pos) > 0.1 || b.distanceTo(L.b.pos) > 0.1) out.bad.push(["WAN line misses", D.name, r.p]);
        }
        drawn++;
      } else if (p._ep) {
        const c = p._cable; if (!c) { out.bad.push(["no cable to host", D.name, r.p, r.dst]); continue; }
        if (c.host !== p._ep || c.host.name !== r.dst || c.a !== d) out.bad.push(["wrong host", D.name, r.p, c.host.name, r.dst]);
        const e = c.pts[c.pts.length - 1]; if (Math.hypot(e.x - c.host.pos.x, e.z - c.host.pos.z) > 0.7) out.bad.push(["cable misses the host", D.name, r.p]);
        if (!near(c.pts[0], DEVICE.mouth(d, p).add(d.pos))) out.bad.push(["cable misses its port", D.name, r.p]);
        drawn++;
      } else out.bad.push(["nothing drawn", D.name, r.p, r.dst]);
    } else {
      bk++;
      if (p._cable) out.bad.push(["cable in a backup port", D.name, r.p]);
      const now = primaryOf(d, p); if (now) { prim++; if (now.p.dst !== p.dst && d.kind !== "fw" && !/Uplink/.test(p.role)) out.bad.push(["primary goes elsewhere", D.name, r.p, now.d.name, now.p.p, now.p.dst]); } else noPrim.push([D.name, r.p, r.dst, r.note]);
      if (p._ep || p._peer) { const x = spareOf(d, p); if (!x) out.bad.push(["no way drawn", D.name, r.p]); else { spareOk++; if (!(p._peer && p._peer.site !== d.site)) { const q = x.curve.getPointAt(0), z = x.curve.getPointAt(1); if (Math.min(q.distanceTo(x.ends[0].at), z.distanceTo(x.ends[0].at)) > 0.2) out.bad.push(["way misses its port", D.name, r.p]); if (Math.min(z.distanceTo(x.ends[1].at), q.distanceTo(x.ends[1].at)) > 0.2) out.bad.push(["way misses the far end", D.name, r.p]); } } }
    }
  }
  return { act, drawn, bk, prim, spareOk, noPrim, live: links.filter((l) => !l.backup).length, bad: out.bad.slice(0, 40), nbad: out.bad.length };
})()
"""

def check(name, ok, why=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  {why}" if why and not ok else ""))
    if not ok:
        FAILED.append(name)


with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader",
                                                        "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
    page = b.new_page(viewport={"width": 1440, "height": 860})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.request.post(URL + "/api/login", data={"username": "admin", "password": "admin12345"})

    page.goto(URL + "/3d/")
    page.wait_for_function("window.__map && __map.ground && __map.settled && window.__live.LV.st", timeout=60000)
    page.wait_for_timeout(2500)
    check("the map opens on the whole canal", page.evaluate("document.body.classList.contains('is-map')"))
    seen = page.evaluate("[...document.querySelectorAll('.mk')].filter(e => e.style.display !== 'none').length")
    check("sites are markers, close ones share one", 8 <= seen < 22)
    check("every site is behind a marker", page.evaluate(
        "Object.values(__map.marks).reduce((n, m) => n + (m.group ? m.group.length : 0), 0) === Object.keys(__map.marks).length"))
    page.click("#sites button[data-site='BR-KAP']")
    page.wait_for_timeout(3200)
    check("a site from the list opens its sheet", "KAP" in page.inner_text("#panel h3"))
    check("and the camera is there", page.evaluate("controls.target.distanceTo(__map.marks['BR-KAP'].pos) < 1"))
    page.click("[data-mpos]")
    page.wait_for_timeout(1500)
    page.mouse.click(860, 300)
    page.click("#posSave")
    page.wait_for_timeout(700)
    saved = page.request.get(URL + "/api/map/info").json()["sites"].get("BR-KAP")
    check("a new position is saved on the server", bool(saved) and saved["exact"])
    page.click("[data-mpos]")
    page.wait_for_timeout(1200)
    page.click("#posReset")
    page.wait_for_timeout(700)
    check("and can go back to the default", "BR-KAP" not in page.request.get(URL + "/api/map/info").json()["sites"])
    page.click("[data-min]")
    page.wait_for_function("__site.current && __site.current.key === 'BR-KAP'", timeout=15000)
    check("the sheet leads into the site's topology", True)
    page.wait_for_timeout(1800)
    check("every network device has a model", page.evaluate("Object.values(devs).every(d => d.model && d.dim && d.mesh.children.includes(d.model))"))
    check("a lamp for every port on the panel", page.evaluate("""Object.values(devs).filter(d => d.hw && d.hw.model).every(d =>
        d._dev.L.filter(l => l.p).length === d.ports.filter(p => !p.notOnModel && p.t !== 'mgmt').length)"""))
    check("a cable ends at its two ports", page.evaluate("""links.filter(l => !l.inter && !l.backup).every(l => {
        const at = (d, p) => DEVICE.portAt(d, p).add(d.pos), c = l.curve.points;
        return c[0].distanceTo(at(l.a, l.pa)) < 0.01 && c[c.length - 1].distanceTo(at(l.b, l.pb)) < 0.01 })"""))
    page.evaluate("select(devs['BR-KAP01-SW01'])")
    page.wait_for_timeout(600)
    check("the front panel shows every port", page.locator(".face button[data-port]").count() == page.evaluate("devs['BR-KAP01-SW01'].ports.length"))
    # cables: each on a track of its own, in a colour of its own, and easy to pick out
    check("no two cables of a site share a track", page.evaluate("""(() => {
        const runs = (c) => { const o = []; for (let i = 1; i < c.pts.length; i++) { const a = c.pts[i - 1], b = c.pts[i], d = b.clone().sub(a);
            for (const k of ['x', 'y', 'z']) if (Math.abs(d[k]) > 0.2 && Math.abs(d[k]) > d.length() * 0.999) o.push([k, a, b]) } return o };
        for (const s of Object.values(sites)) { const all = (s.cables || []).map(runs);
          for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) for (const [k, a, b] of all[i]) for (const [m, c, d] of all[j]) {
            if (k !== m) continue;
            const gap = Math.hypot(...['x', 'y', 'z'].filter((q) => q !== k).map((q) => a[q] - c[q]));
            const over = Math.min(Math.max(a[k], b[k]), Math.max(c[k], d[k])) - Math.max(Math.min(a[k], b[k]), Math.min(c[k], d[k]));
            if (gap < 0.05 && over > 0.05) return false } }
        return true })()"""))
    page.evaluate("__site.enter(sites['DC-ISMAILIA'])")
    page.wait_for_function("nearSite === sites['DC-ISMAILIA'] && !tween", timeout=20000)
    page.wait_for_timeout(1500)
    check("every cable is found under the pointer", page.evaluate("""nearSite.cables.every((c) => {
        const v = c.curve.getPointAt(0.5).project(camera), h = TRACE.at((v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight, 7);
        return h && h.c === c })"""))
    x, y = page.evaluate("(() => { const v = nearSite.runs[12].curve.getPointAt(0.45).project(camera); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight] })()")
    page.mouse.move(x - 2, y)
    page.mouse.move(x, y)
    check("pointing at a cable names both ends", page.evaluate("TRACE.lit.length === 1 && TRACE.lit[0] === nearSite.runs[12]") and page.locator(".ctag").count() == 2)
    page.mouse.click(x, y)
    page.mouse.move(700, 890)
    page.wait_for_timeout(300)
    check("a click keeps the cable lit", page.evaluate("TRACE.lit.length === 1 && TRACE.lit[0] === nearSite.runs[12] && current === TRACE.lit[0].host"))
    page.evaluate("select(sites['DC-ISMAILIA'], { stay: true })")
    check("the sheet lists every cable", page.locator(".cbl").count() == page.evaluate("nearSite.cables.length"))
    page.locator(".cbl").nth(3).hover()
    check("a row of the list lights its cable", page.evaluate("TRACE.lit.length") == 1)
    page.click('[data-hue="type"]')
    check("cables can be coloured by type", page.evaluate("nearSite.cords.every((c) => c.L._lvc != null || c.L.obj.material.color.getHex() === C[c.L.cls])"))
    page.click('[data-hue="each"]')
    page.evaluate("select(devs['DC-ISMAILIA01-FW01'])")
    page.wait_for_timeout(400)
    check("the sheet of a firewall opens with its live data", page.locator(".lv-dev").count() == 1)
    page.click("#isoBack")
    page.wait_for_function("document.body.classList.contains('is-map')", timeout=15000)
    for view, test in (("topology", "mode === 'physical' && !document.body.classList.contains('is-map')"), ("simulator", "PKT.isOpen()"),
                       ("map", "!PKT.isOpen() && document.body.classList.contains('is-map')")):
        page.click(f"#shell [data-page='{view}']")
        page.wait_for_timeout(900)
        check(f"navigation: {view}", page.evaluate(test) and page.get_attribute(f"#shell [data-page='{view}']", "aria-current") == "page")

    for route, want in (("overview", "Sites along the canal"), ("problems", "problems"), ("incidents", "Incidents"), ("analysis", "Analysis"),
                        ("logs", "Logs"), ("devices", "BR-KAP01-CE01"), ("hosts", "Hosts"), ("settings", "Settings"), ("map", "Port Said DC")):
        page.goto(URL + "/#/" + route)
        page.wait_for_timeout(1300)
        check(f"page: {route}", want.lower() in page.inner_text("#view").lower())
    page.goto(URL + "/#/overview")
    page.wait_for_timeout(1200)
    page.fill("#gq", "100.125.0.113")
    check("search finds a device by address", "BR-BALLAH-CE01" in page.inner_text("#gHits"))
    page.press("#gq", "Enter")
    page.wait_for_timeout(900)
    check("and Enter opens it", "BR-BALLAH-CE01" in page.inner_text("#view h2"))

    # every link against its row in the port mapping: right device, right port, right host. A backup port
    # has no cable; it shows the cable in use and a broken line, never a cable of its own
    page.goto(URL + "/3d/")
    page.wait_for_function("window.__map && __map.settled && window.__live && window.__live.LV.st", timeout=60000)
    page.wait_for_timeout(800)
    r = page.evaluate(LINKS)
    check(f"all {r['act']} live rows of the port mapping are drawn, port to port", r["drawn"] == r["act"] > 500 and not r["bad"], r["bad"][:5])
    check(f"none of the {r['bk']} backup ports has a cable, and each shows where one would go", r["spareOk"] == r["bk"] > 100)
    page.evaluate("(setMode('physical'), select(devs['CC-ISMAILIA02-A-SW03']), null)")
    page.wait_for_timeout(300)
    check("a switch shows its live trunk and its backup trunk", page.evaluate(
        "[TRACE.lit.some(c => c.a.name + c.b?.name === 'CC-ISMAILIA02-A-SW01CC-ISMAILIA02-A-SW03'), TRACE.spare.map(x => x.d.name + ' ' + x.p.p).join()]") in ([True, "CC-ISMAILIA02-A-SW02 G2/0/7"], [True, "CC-ISMAILIA02-A-SW03 G1/0/2"]))
    page.evaluate("(highlightPort(devs['CC-ISMAILIA02-A-SW03'], 19), null)")
    check("a backup port of a host: its real cable, and the empty port named so", page.evaluate(
        "TRACE.lit.map(c => c.a.name + ' ' + c.pa.p + ' ' + c.host.name).join()") == "CC-ISMAILIA02-A-SW01 G1/0/24 MLS-ISM-WS" and page.locator(".ctag.off").count() == 1
        and "not connected" in page.inner_text(".ctag.off") and page.evaluate("hl.children.length") == 0)

    # Zabbix risks: nothing while all is well, then a mark and a popup where the risk is
    def scenario(name):
        page.request.post(URL + "/api/demo/scenario/" + name)

    scenario("clear")
    page.goto(URL + "/3d/")
    page.wait_for_function("window.__map && __map.settled && window.__live.LV.st && ZBX.now.on", timeout=60000)
    page.wait_for_timeout(1200)
    check("Zabbix: nothing on the screen while all is well", page.locator(".zx-card, [data-risk], .lb-risk").count() == 0
          and page.evaluate("RISK.group.children.length") == 0)
    scenario("zabbix_high")
    page.wait_for_selector(".zx-card", timeout=8000)
    page.wait_for_timeout(700)
    check("a risk opens a popup by itself", "High risk" in page.inner_text(".zx-card") and "DC-ISMAILIA01-FW01" in page.inner_text(".zx-card"))
    check("and turns its site red on the map", page.evaluate("""__map.marks['DC-ISMAILIA'].status === 'bad' &&
        document.querySelector("#sites button[data-site='DC-ISMAILIA']").dataset.risk === '1'"""))
    page.click(".zx-card .zx-go")
    page.wait_for_function("__site.current && __site.current.key === 'DC-ISMAILIA'", timeout=15000)
    page.wait_for_timeout(2500)
    check("Show it leads to the device", page.inner_text("#panel h3") == "DC-ISMAILIA01-FW01" and "CPU utilization is above 90%" in page.inner_text(".zx-sheet"))
    check("the sign and the reason stand on the device", page.evaluate(
        "RISK.group.children.some(c => c.isSprite && c.visible) && devs['DC-ISMAILIA01-FW01'].label.el.querySelector('.lb-risk') !== null"))
    check("a popup that was seen does not come back", page.locator(".zx-card").count() == 0)
    page.reload()
    page.wait_for_function("window.__live && window.__live.LV.st && ZBX.now.problems.length", timeout=60000)
    page.wait_for_timeout(600)
    check("not even on the next page", page.locator(".zx-card").count() == 0)
    scenario("zabbix_many")
    page.wait_for_function("document.querySelectorAll('.zx-card').length === 3", timeout=8000)
    check("many risks: the worst three, and a count", page.inner_text(".zx-card >> nth=0").startswith("Disaster") and "2 more" in page.inner_text("#zxMore"))
    page.click(".zx-card >> nth=0 >> [data-zx-do=ack]")
    page.wait_for_function("ZBX.now.problems.find(p => p.level === 5).acked", timeout=8000)
    page.wait_for_timeout(500)  # the popup fades out, and the next in line takes its place
    check("acknowledged from the popup", "Disaster" not in page.inner_text("#zxCards")
          and page.inner_text(".zx-card >> nth=2").startswith("Average risk"))
    scenario("clear")
    page.wait_for_selector(".zx-card.over", timeout=8000)
    check("a risk that ends says so", "Resolved" in page.inner_text(".zx-card.over >> nth=0"))
    page.wait_for_function("!document.querySelector('.zx-card')", timeout=12000)
    page.wait_for_timeout(600)
    check("and leaves nothing behind", page.locator("[data-risk], .lb-risk").count() == 0 and page.evaluate("RISK.group.children.length") == 0)
    scenario("zabbix_many")
    page.goto(URL + "/#/zabbix")
    page.wait_for_function("document.querySelectorAll('.zx-t tr').length === 6 && document.querySelectorAll('#zxHosts tr').length > 50", timeout=8000)
    check("the Zabbix page lists them, with no popup over the list", page.locator(".zx-card:not(.out)").count() == 0)
    page.goto(URL + "/3d/?host=" + "VTS-SCA-KP01%7C10.1.104.6")
    page.wait_for_function("window.__site && __site.current && __site.current.key === 'BR-KAP'", timeout=60000)
    page.wait_for_timeout(1500)
    check("a link opens a host in its site", "VTS-SCA-KP01" in page.inner_text("#panel h3") and "Zabbix agent" in page.inner_text(".zx-sheet"))
    scenario("clear")
    check("no script errors", not errors)
    if errors:
        print(errors[:5])
    b.close()
sys.exit(1 if FAILED else 0)
