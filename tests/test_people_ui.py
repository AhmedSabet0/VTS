"""The People pages in a real browser, first with the demo people, then with what a domain
controller and a workstation send.

    pip install playwright && playwright install chromium
    DEMO_MODE=1 ADMIN_PASSWORD=admin12345 python -m uvicorn app.main:app --port 8080 &      (a new database)
    python tests/test_people_ui.py [http://127.0.0.1:8080] [path to a Chrome binary]
"""

import datetime as dt
import json
import sys
import urllib.request

from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080"
CHROME = sys.argv[2] if len(sys.argv) > 2 else None
bad = 0


def T(name, ok, got=None):
    global bad
    bad += not ok
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  -> {got!r}"[:700]))


def t(minutes):
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=minutes)).isoformat()


with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1279, "height": 665})
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("dialog", lambda d: d.accept())
    pg.request.post(URL + "/api/login", data={"username": "admin", "password": "admin12345"})

    def go(h, sel):
        pg.goto("about:blank")
        pg.goto(URL + "/#/" + h)
        pg.wait_for_selector(sel, timeout=20000)
        pg.wait_for_timeout(500)

    go("people", "#list tbody tr")
    T("the list has everybody, with the note that they are invented", pg.locator("#list tbody tr").count() == 10 and "invented" in pg.inner_text("#ppTop"), pg.inner_text("#ppTop"))
    T("the whole menu fits his window", pg.evaluate("(() => { const n = document.querySelector('#shell'); return n.scrollHeight <= n.clientHeight + 1 && document.querySelector('#shell [data-page=settings]').getBoundingClientRect().bottom <= innerHeight; })()"),
      pg.evaluate("[document.querySelector('#shell').scrollHeight, innerHeight, document.querySelector('#shell [data-page=settings]').getBoundingClientRect().bottom]"))
    pg.select_option("[data-f=show]", "on")
    T("filter: signed in now", pg.locator("#list tbody tr").count() == pg.locator("#list tbody .pill.up").count() > 0)
    pg.fill("#lq", "")
    pg.click("#lclear")
    pg.click("text=Tarek Ragab")
    pg.wait_for_selector("#ppL .pe")
    x = pg.inner_text("#ppL")
    T("a person: five refusals are one line", "Refused 5 times at INF-WS-SU01" in x and "Wrong password, from" in x, x[:300])
    T("  and the lockout, and who unlocked it", "Locked out, from INF-WS-SU01" in x and "Account unlocked by adm.zaki" in x)
    T("  screen locks are left out until asked for", "Locked the screen" not in x)
    pg.select_option("#ppShow", "all")
    T("  and shown when asked for", "Locked the screen" in pg.inner_text("#ppL"))
    pg.click("#ppUsed a >> nth=0")
    pg.wait_for_selector("#hUsed .pe")
    T("the page of a computer says who used it", "Who signed in here" in pg.inner_text("#hUsed") and pg.locator("#hUsed a[href^='#/person/']").count() > 0, pg.inner_text("#hUsed")[:300])
    pg.keyboard.press("Control+k")
    pg.keyboard.type("tarek")
    pg.wait_for_timeout(400)
    T("the search finds a person", pg.locator("a[href*='#/person/t.ragab']").count() > 0)
    pg.keyboard.press("Enter")
    pg.wait_for_selector("#ppPage[data-id='t.ragab']")
    go("people/activity", "#paL .pe")
    T("the activity of everybody", pg.locator("#paL .pe").count() > 5 and "screen" not in pg.inner_text("#paL"))
    pg.fill("#paQ", "su01")
    pg.wait_for_timeout(700)
    T("  searched", "q=su01" in pg.url and "SU01" in pg.inner_text("#paL .pe >> nth=0"), pg.url)

    # connect
    go("settings/ad", "#adTok")
    pg.click("#adTok")
    pg.wait_for_timeout(300)
    T("localhost is refused: on the controller it is the controller", "localhost is the controller itself" in pg.inner_text("#adErr") if "127.0.0.1" in URL or "localhost" in URL else True, pg.inner_text("#adErr"))
    pg.fill("#adUrl", "http://10.1.20.93:8080/")
    pg.click("#adTok")
    pg.wait_for_selector("#adStep:not([hidden])")
    cmd = pg.inner_text("#adCmd")
    tok = cmd.rsplit(" ", 1)[1]
    T("the command to paste, with address and token", "$u = 'http://10.1.20.93:8080'" in cmd and len(tok) == 48 and tok.isalnum() and "-Role Workstation" in (pg.locator("#adPc pre").text_content() or ""), cmd)

    # what the two scripts would send
    def push(body):
        r = urllib.request.Request(URL + "/api/ingest/windows", json.dumps(body).encode(), {"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
        return json.load(urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r))

    push({"computer": "SCA-DC-ISM01", "role": "dc", "domain": {"dns": "vts.internal", "netbios": "VTS"},
          "users": [{"sam": "vts.su01", "display": "Suez workstation 1", "dept": "Suez", "enabled": True}, {"sam": "o.kamel", "display": "عمر كامل <b>", "dept": "Suez", "enabled": True}],
          "events": [{"id": 4768, "rec": 1, "time": t(30), "computer": "SCA-DC-ISM01", "data": {"TargetUserName": "o.kamel", "Status": "0x0", "IpAddress": "::ffff:10.1.7.1"}}]})
    go("people", "#list tbody tr")
    x = pg.inner_text("#list")
    T("the first real push takes the invented people away", pg.locator("#list tbody tr").count() == 2 and "Tarek" not in x and "vts.internal" in pg.inner_text(".page-h"), x)
    T("a name is text, whatever is in it", "عمر كامل <b>" in x)
    T("seen by the controller only: a place, and no claim that he is still there", "VTS-TD-SU01" in x and "Signed in\n" not in x and pg.locator("#list .pill.up").count() == 0, x)
    go("person/o.kamel", "#ppL .pe")
    T("  and his page says why", "the domain controller only sees the sign-in" in pg.inner_text("#ppNow"), pg.inner_text("#ppNow"))
    push({"computer": "VTS-TD-SU01", "role": "pc", "events": [{"id": 4624, "rec": 9, "time": t(30), "computer": "VTS-TD-SU01.vts.internal", "data": {"TargetUserName": "o.kamel", "TargetDomainName": "VTS", "LogonType": "2", "TargetLogonId": "0x9"}}]})
    pg.wait_for_function("document.querySelector('#ppNow').innerText.includes('Signed in')", timeout=25000)
    T("with the workstation reporting, his page changes by itself", "VTS-TD-SU01, since" in pg.inner_text("#ppNow") and pg.locator("#ppL .pe").count() == 1 and "Still signed in" in pg.inner_text("#ppL"), pg.inner_text("#ppL"))
    go("settings/ad", "#adSrc table")
    T("the settings list both sources", "SCA-DC-ISM01" in pg.inner_text("#adSrc") and "VTS-TD-SU01" in pg.inner_text("#adSrc") and "2 accounts of vts.internal" in pg.inner_text("#adSrc"), pg.inner_text("#adSrc"))

    # nothing sticks out, on any size
    for w, h in ((1279, 665), (1920, 1000), (820, 1100), (390, 844)):
        pg.set_viewport_size({"width": w, "height": h})
        for page, sel in (("people", "#list"), ("person/o.kamel", "#ppPage"), ("people/activity", "#ppAct"), ("settings/ad", ".pp-set")):
            go(page, sel)
            over = pg.evaluate("document.documentElement.scrollWidth - innerWidth")
            if over > 1:
                T(f"{page} at {w} px", False, over)
    T("the pages fit from 390 to 1920 px", True)

    # a viewer
    pg.set_viewport_size({"width": 1279, "height": 665})
    pg.request.post(URL + "/api/users", data={"username": "viewer9", "password": "viewer12345", "role": "viewer"})
    pg.request.post(URL + "/api/login", data={"username": "viewer9", "password": "viewer12345"})
    go("people", "#view p")
    T("a viewer: no menu entry, no data", not pg.is_visible("#shell [data-page=people]") and "Only an administrator" in pg.inner_text("#view"))
    pg.keyboard.press("Control+k")
    pg.keyboard.type("kamel")
    pg.wait_for_timeout(400)
    T("  and nothing in the search", pg.locator("a[href*='#/person/']").count() == 0)
    b.close()
print("page errors:", errors or "none")
print("failed:", bad)
sys.exit(1 if bad or errors else 0)
