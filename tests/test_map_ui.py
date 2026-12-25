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


def check(name, ok):
    print(("ok   " if ok else "FAIL ") + name)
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
    check("no script errors", not errors)
    if errors:
        print(errors[:5])
    b.close()
sys.exit(1 if FAILED else 0)
