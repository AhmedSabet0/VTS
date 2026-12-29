"""Drives the search and the inventory pages in a real browser, in demo mode.

    pip install playwright && playwright install chromium
    DEMO_MODE=1 ADMIN_PASSWORD=admin12345 python -m uvicorn app.main:app --port 8080 &
    python tests/test_pages_ui.py [http://127.0.0.1:8080] [path to a Chrome binary]
"""

import csv
import io
import re
import sys

from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080"
CHROME = sys.argv[2] if len(sys.argv) > 2 else None
FAILED = []
PAGES = ["overview", "sites", "site/DC-ISMAILIA", "site/DC-ISMAILIA/hosts", "site/DC-ISMAILIA/cables", "site/DC-ISMAILIA/vlans", "site/BR-KAP/events",
         "site/BR-FANARA", "devices", "device/DC-ISMAILIA01-A-SW01", "device/DC-ISMAILIA01-A-SW01/port/G1%2F0%2F9", "device/CC-ISMAILIA02-A-SW03/port/G1%2F0%2F2",
         "device/BR-BALLAH-SW01/ports", "device/BR-BALLAH-SW01/hosts", "device/BR-BALLAH-SW01/events", "device/BR-BALLAH-SW01/settings", "device/DC-ISMAILIA01-FW02",
         "hosts", "host/VTS-RIU-BA01%7C10.1.105.3", "host/VTS-AD-IS01%7C10.1.1.30", "cables", "cables?show=backup", "cables?show=free", "vlans", "vlan/102", "vlan/99",
         "problems", "problems/history", "analysis", "incidents", "zabbix", "logs", "help", "settings/monitoring", "settings/users"]
DEAD = """(ls) => ls.filter((h) => { const [r, ...a] = h.slice(2).split('?')[0].split('/').map(decodeURIComponent), D = NET.data;
  if (r === 'device') return !D.devs.has(a[0]) || (a[1] === 'port' && !D.rows.has(a[0] + '|' + a[2]));
  if (r === 'site') return !D.sites.has(a[0]);
  if (r === 'host') return !D.byKey.has(a.join('/'));
  if (r === 'vlan') return !D.vlans.has(a[0]) || (a[1] && !D.vlans.get(a[0]).sites.has(a[1]));
  return !(r in PAGES || ['problems','incidents','incident','analysis','zabbix','logs','settings','overview','map'].includes(r)); })"""


def check(name, ok, why=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  {why}" if why and not ok else ""))
    if not ok:
        FAILED.append(name)


with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    page = b.new_page(viewport={"width": 1440, "height": 860})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.request.post(URL + "/api/login", data={"username": "admin", "password": "admin12345"})
    page.goto(URL + "/#/overview")
    page.wait_for_function("window.__app && __app.LIVE && NET.data && document.querySelector('.ov-kpi')", timeout=20000)

    def go(h, ms=500):
        page.evaluate("(h) => { location.hash = '#/' + h }", h)
        page.wait_for_timeout(ms)

    # ---- the search
    def find(q):
        page.keyboard.press("Control+k")
        page.fill("#gq", q)
        page.wait_for_timeout(60)
        return page.inner_text("#gHits")

    for q, want, what in (("10.1.105.3", "VTS-RIU-BA01", "a host by its address"), ("sw03 1/0/7", "CC-ISMAILIA02-A-SW03 G1/0/7", "a port, without its G"),
                          ("GigabitEthernet0/9 ballah", "BR-BALLAH-SW01 G0/9", "a port by the name IOS gives it"), ("WN287", "SW1-O-G9/VTS-SRV1-ILO", "a cable by its KNC number"),
                          ("vlan 102", "Radar site equipment", "a VLAN"), ("10.1.105", "10.1.105.0/24", "a subnet"), ("active directory", "VTS-AD-IS01", "a virtual machine by what it runs"),
                          ("printer", "PRT-ISM05", "a printer"), ("10.1.105.77", "falls in VLAN 102 at Ballah", "where an unknown address belongs"),
                          ("free port", "Find a free port", "a task"), ("kap", "Radar site", "a site"), ("zzzz", "Nothing matches", "and says so when there is nothing")):
        t = find(q)
        check(f"search finds {what}", want in t, t[:160])
    find("sw03 1/0/2 ismailia02")
    page.press("#gq", "Enter")
    page.wait_for_timeout(500)
    check("Enter opens the port", "/device/CC-ISMAILIA02-A-SW03/port/G1%2F0%2F2" in page.url and "takes over from CC-ISMAILIA02-A-SW03 G1/0/1" in re.sub(r"\s+", " ", page.inner_text("#dPort")))
    page.keyboard.press("Control+k")
    page.fill("#gq", "")
    page.wait_for_timeout(100)
    check("what was opened before is offered again", "Opened before" in page.inner_text("#gHits") and "CC-ISMAILIA02-A-SW03 G1/0/2" in page.inner_text("#gHits"))
    page.keyboard.press("Escape")
    check("Escape closes it", page.locator("#gHits").is_hidden())

    # ---- every page opens, says something, and leads only to pages that exist
    links, bad = set(), []
    for h in PAGES:
        go(h)
        t = page.inner_text("#view")
        if errors or len(t) < 40 or re.search(r"\bundefined\b|\bNaN\b|\[object", t) or page.evaluate("document.documentElement.scrollWidth > innerWidth"):
            bad.append((h, errors[:1], t[:60]))
        errors.clear()
        links.update(page.evaluate("[...document.querySelectorAll('#view a[href^=\"#/\"]')].map((a) => a.getAttribute('href'))"))
    check(f"{len(PAGES)} pages open without a fault", not bad, bad[:3])
    dead = page.evaluate(DEAD, sorted(links))
    check(f"none of {len(links)} links is dead", len(links) > 1000 and not dead, dead[:5])

    # ---- the data behind them
    r = page.evaluate("""() => { const D = NET.data, n = { ports: 0, off: [] };
      for (const d of D.devs.values()) for (const p of d.ports) { if (p.st !== 'Active' || NET.blank(p.dst)) continue; n.ports++;
        const c = D.ofPort.get(d.name + '|' + p.p), far = c && (c.a.dev === d.name && c.a.port === p.p ? c.b : c.a);
        if (!far || (far.dev || far.name) !== p.dst) n.off.push([d.name, p.p, p.dst]); }
      n.cables = D.cables.length; n.twice = D.cables.length - new Set(D.cables.map((c) => [c.a.dev + c.a.port, (c.b.dev || c.b.name) + c.b.port].sort().join())).size; return n; }""")
    check(f"all {r['ports']} connected ports lead where the port mapping says", r["ports"] > 500 and not r["off"], r["off"][:4])
    check("and no cable is listed twice", r["twice"] == 0)
    check("the IP list is in: virtual machines too", page.evaluate("NET.data.hosts.filter((h) => h.virtual).length") > 60)

    # ---- a device and its ports
    go("device/DC-ISMAILIA01-A-SW01")
    check("the front of the device has every port", page.locator("#dFace a").count() == page.evaluate("NET.data.devs.get('DC-ISMAILIA01-A-SW01').ports.length"))
    page.click("#dFace a[title^='G1/0/9:']")
    page.wait_for_timeout(300)
    t = re.sub(r"\s+", " ", page.inner_text("#dPort"))
    check("a port shows its cable end to end", all(x in t for x in ("SW1-O-G9/VTS-SRV1-ILO, KNC WN287", "VTS-ILO-IS01", "Move the cable to DC-ISMAILIA01-A-SW02 G2/0/9")), t[:200])
    page.click("#dPort .ce a >> text=VTS-ILO-IS01")
    page.wait_for_timeout(400)
    check("and leads to the host at its end", page.inner_text("#view h2") == "VTS-ILO-IS01")
    go("host/VTS-AD-IS01%7C10.1.1.30")
    page.click("#hPing")
    page.wait_for_function("document.querySelector('#hPingOut').className.includes('good')", timeout=8000)
    check("a virtual machine can be pinged from its page", "10.1.1.30 answers" in page.inner_text("#hPingOut"))
    check("nothing outside the lists can be", page.request.post(URL + "/api/tools/ping", data={"ip": "8.8.8.8"}).status == 400)

    # ---- lists
    go("devices?type=fw")
    n = page.locator("#list tbody tr").count()
    check("a list opens with the filter of its address", n == page.evaluate("[...NET.data.devs.values()].filter((d) => d.kind === 'fw').length") and f"{n} of" in page.inner_text("#lcount"))
    page.click("#lclear")
    page.click("#list th button >> text=Device")
    first = page.inner_text("#list tbody tr >> nth=0")
    page.click("#list th button >> text=Device")
    check("sorts both ways, and the address keeps it", first != page.inner_text("#list tbody tr >> nth=0") and "sort=-Device" in page.url)
    page.fill("#lq", "kap")
    with page.expect_download() as d:
        page.click("#lcsv")
    rows = list(csv.reader(io.StringIO(open(d.value.path(), encoding="utf-8-sig").read())))
    check("the download has what is shown", rows[0][:2] == ["Device", "IP"] and sorted(x[0] for x in rows[1:]) == ["BR-KAP01-CE01", "BR-KAP01-SW01"], rows[:3])
    page.click("#list tbody tr >> nth=0 >> td >> nth=4")
    page.wait_for_timeout(300)
    check("a click anywhere on a row opens it", "/device/BR-KAP01-" in page.url)
    go("hosts/VTS-SCA-KP01")
    check("addresses of older versions still work", page.locator("#list tbody tr").count() == 1 and "VTS-SCA-KP01" in page.inner_text("#list tbody"))
    page.click("#tbStat a >> nth=0")
    page.wait_for_timeout(400)
    check("a count in the top bar opens the list it counts", "devices?status=up" in page.url)

    # ---- sections
    go("incidents")
    check("incidents are a part of Problems", page.inner_text("#subnav [aria-current]").startswith("Incidents") and page.get_attribute("#shell [data-page=problems]", "aria-current") == "page")
    go("settings/alerts", 900)
    check("Settings shows one part at a time", page.locator("#view .card:visible").count() == 1 and "Where to send alerts" in page.inner_text("#view"))

    # ---- a viewer sees no control that is not theirs
    page.request.post(URL + "/api/users", data={"username": "looker", "password": "looker12345", "role": "viewer"})
    v = b.new_context(viewport={"width": 1440, "height": 860})
    look = v.new_page()
    look.request.post(URL + "/api/login", data={"username": "looker", "password": "looker12345"})
    look.goto(URL + "/#/device/BR-KAP01-SW01")
    look.wait_for_selector("#dTabs a", timeout=15000)
    check("a viewer has no Settings", "Settings" not in look.inner_text("#dTabs") and look.locator("#shell [data-page=settings]").is_hidden())
    look.fill("#gq", "users")
    look.wait_for_timeout(200)
    check("and is not offered them in the search", "Users" not in look.inner_text("#gHits"))
    v.close()
    page.request.delete(URL + "/api/users/looker")

    # ---- on the 3D page the same search shows the thing in place
    c = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
    page = c.new_page(viewport={"width": 1440, "height": 860})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.request.post(URL + "/api/login", data={"username": "admin", "password": "admin12345"})
    page.goto(URL + "/3d/")
    page.wait_for_function("window.__map && __map.settled && window.OPEN3D && window.__live.LV.st", timeout=60000)
    page.keyboard.press("Control+k")
    page.fill("#gq", "WN287")
    page.wait_for_function("document.querySelector('#gHits .hit')", timeout=15000)
    page.wait_for_timeout(300)
    page.keyboard.press("Enter")
    page.wait_for_function("pickedPort && pickedPort.d.name === 'DC-ISMAILIA01-A-SW01' && pickedPort.d.ports[pickedPort.i].p === 'G1/0/9'", timeout=30000)
    check("a cable is lit where it runs", page.evaluate("TRACE.lit.length") == 1 and "/3d/" in page.url)
    check("its sheet leads to the page of the device", page.get_attribute("#panel .where a", "href") == "/#/device/DC-ISMAILIA01-A-SW01")
    page.goto(URL + "/3d/?view=failure&dev=BR-KAP01-CE01")
    page.wait_for_function("window.OPEN3D && typeof failState !== 'undefined' && failState && document.querySelector('#panel h3')", timeout=60000)
    check("a link opens the failure test of a device", "BR-KAP01-CE01" in page.inner_text("#panel h3"))
    check("no script errors", not errors, errors[:3])
    c.close()
    b.close()
sys.exit(1 if FAILED else 0)
