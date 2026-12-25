"""The Zabbix connection, against a stand-in that answers the way 6.0, 6.4, 7.0 and 7.2 do.

    pip install -r requirements.txt
    python tests/test_zabbix.py

The same calls were run against real Zabbix 6.0.49, 7.0.33 and 7.4.17 frontends when this was
written; the stand-in keeps the parts that differ between them.
"""

import asyncio
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, ROOT)

TOKEN = "a1b2" * 16
FW, SW, PC, LOST = "10.2.1.24", "100.125.0.19", "10.1.104.6", "192.0.2.77"


class Z:
    """What the stand-in holds. The tests change it as they go."""
    version = "7.4.17"
    drop_header = False     # Apache without the SetEnvIf line
    down = False            # HTTP 502
    stale = 0               # age of the newest value, seconds
    base = "/zabbix"
    calls = []
    acks = []
    host = [("1", "ISM-FW", FW), ("2", "SUEZ-ACCESS", SW), ("3", "DC-PORTSAID01-CE01.vts.local", LOST), ("4", "Service PC", "192.0.2.1"),
            ("5", "KAP scada", PC), ("6", "Printer", "192.0.2.2")]
    problems = {}           # event id -> (host id, severity, name, opdata)
    dependent = set()       # event ids whose trigger follows from another one
    pings = {"1": (1, 0.004, 0), "2": (0, 0, 100)}


def answer(method, p):
    t = int(time.time())
    if method == "host.get":
        return [{"hostid": i, "host": n, "name": n, "maintenance_status": "0",
                 "interfaces": [{"ip": ip, "dns": "", "type": "2", "main": "1", "available": "0", "error": ""}]} for i, n, ip in Z.host]
    if method == "problem.get":
        ids = p.get("hostids")
        return [{"eventid": e, "objectid": "t" + e, "clock": str(t - 90), "name": n, "severity": str(s), "opdata": o,
                 "acknowledged": "1" if e in Z.acks else "0"} for e, (h, s, n, o) in Z.problems.items()
                if s in p["severities"] and (ids is None or h in ids)]
    if method == "trigger.get":
        out = []
        for x in p["triggerids"]:
            h = Z.problems[x[1:]][0]
            if x[1:] in Z.dependent and p.get("skipDependent"):
                continue
            out.append({"triggerid": x, "manual_close": "0", "hosts": [{"hostid": h, "host": Z.host[int(h) - 1][1], "name": Z.host[int(h) - 1][1]}]})
        return out
    if method == "item.get":
        out = []
        for h, (up, rtt, loss) in Z.pings.items():
            if h in p["hostids"]:
                for k, v, u in (("icmpping", up, ""), ("icmppingsec", rtt, "s"), ("icmppingloss", loss, "%")):
                    out.append({"hostid": h, "key_": k, "name": k, "lastvalue": str(v), "lastclock": str(t - Z.stale), "units": u})
        return out
    if method == "event.get":
        return [{"eventid": "50", "name": "Old one", "clock": str(t - 9000), "severity": "4", "r_eventid": "51"}]
    if method == "event.acknowledge":
        assert p["action"] == 6, "acknowledge and message, never close"
        Z.acks.append(p["eventids"][0])
        Z.message = p["message"]
        return {"eventids": p["eventids"]}
    raise KeyError(method)


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path != Z.base + "/api_jsonrpc.php":
            return self.out(404, b"<html>not here</html>")
        if Z.down:
            return self.out(502, b"<html>bad gateway</html>")
        q = json.loads(body)
        v = tuple(int(x) for x in Z.version.split(".")[:2])
        header = self.headers.get("Authorization", "").removeprefix("Bearer ") if v >= (6, 4) and not Z.drop_header else ""
        if q["method"] == "apiinfo.version":
            assert "auth" not in q and "Authorization" not in self.headers, "the version call takes no token"
            return self.ok(q, Z.version)
        if "auth" in q and v >= (7, 2):
            return self.err(q, 'Invalid parameter "/": unexpected parameter "auth".')
        tok = header or q.get("auth")
        Z.calls.append((q["method"], "header" if header else "body"))
        if tok != TOKEN:
            return self.err(q, "Not authorized.")
        self.ok(q, answer(q["method"], q["params"]))

    def do_GET(self):
        self.out(200, b"<html>login</html>")

    def ok(self, q, r):
        self.out(200, json.dumps({"jsonrpc": "2.0", "result": r, "id": q["id"]}).encode())

    def err(self, q, text):
        self.out(200, json.dumps({"jsonrpc": "2.0", "error": {"code": -32602, "message": "Invalid params.", "data": text}, "id": q["id"]}).encode())

    def out(self, code, body):
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class Redirect(BaseHTTPRequestHandler):
    def do_POST(self):
        self.send_response(301)
        self.send_header("Location", "https://zabbix.example/")
        self.end_headers()

    def log_message(self, *a):
        pass


def serve(h):
    s = ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s, f"http://127.0.0.1:{s.server_port}"


async def main():
    srv, url = serve(Handler)
    red, moved = serve(Redirect)
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"):
        os.environ.pop(k, None)
    tmp = tempfile.mkdtemp()
    os.environ.update(DEMO_MODE="0", ADMIN_USER="admin", ADMIN_PASSWORD="local-pass-1", SECRET_KEY="test-key",
                      DATABASE_URL=f"sqlite+aiosqlite:///{tmp}/t.db", SYSLOG_PORT="0", TRAP_PORT="0", REMOTE_AUTH_URL="")
    import httpx
    from app import engine, main as m, poller, topo, zabbix as zb
    from app.state import STATE

    async def nobody(ips, **kw):  # this server reaches nothing by itself
        return {ip: (False, None, 1.0) for ip in ips}
    poller.ping_many = nobody

    # --- every dialect
    async def says(**kw):
        return await zb.test({"url": url, "token": TOKEN, **kw})
    for v, how in (("6.0.49", "body"), ("6.4.21", "header"), ("7.0.33", "header"), ("7.4.17", "header")):
        Z.version, Z.calls = v, []
        topo.load() if topo.TOPO is None else None
        r = await says()
        assert r["ok"] and r["version"] == v and r["hosts"] == 6, (v, r)
        assert {c[1] for c in Z.calls} == {how}, (v, Z.calls)
    Z.drop_header, Z.version = True, "7.0.33"
    assert (await says())["ok"], "up to 7.0 a web server that drops the header is worked around"
    Z.version = "7.4.17"
    r = await says()
    assert not r["ok"] and "SetEnvIf" in r["error"], "later it is explained"
    Z.drop_header = False
    print("every version since 6.0: ok")

    # --- what goes wrong is said in words
    Z.version = "5.4.12"
    assert "6.0 or later" in (await says())["error"]
    Z.version = "7.4.17"
    assert "refused the API token" in (await says(token="x"))["error"]
    assert "zabbix.example" in (await says(url=moved))["error"]
    assert "Cannot reach" in (await says(url="http://127.0.0.1:9"))["error"]
    assert (await says(url=url + "/zabbix/index.php"))["ok"] and (await says(url=url + "/zabbix/"))["ok"], "the address of any page will do"
    for bad in ("file:///etc/passwd", "ftp://x", "http://"):
        try:
            zb.candidates(bad)
            raise SystemExit("accepted " + bad)
        except zb.ZabbixError:
            pass
    print("errors: ok")

    async with m.app.router.lifespan_context(m.app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=m.app), base_url="http://t") as c:
            assert (await c.get("/api/zabbix/status")).status_code == 401
            assert (await c.post("/api/login", json={"username": "admin", "password": "local-pass-1"})).status_code == 200
            await c.post("/api/users", json={"username": "eye", "password": "viewer-pass", "role": "viewer"})

            async def state():
                return (await c.get("/api/state")).json()["zabbix"]

            async def until(test, sec=6):
                for _ in range(int(sec * 20)):
                    if test(await state()):
                        return await state()
                    await asyncio.sleep(0.05)
                raise AssertionError(await state())
            assert await state() == {"on": False}, "off until it is set up"

            # --- set up, quiet, then a risk
            r = await c.put("/api/settings", json={"zabbix": {"enabled": True, "url": url, "token": TOKEN, "interval": 10}})
            assert r.status_code == 200, r.text
            await until(lambda z: z.get("ok"), 12)
            assert (await state())["problems"] == [], "nothing is wrong: nothing is shown"
            s = (await c.get("/api/settings")).json()["zabbix"]
            assert s["token"] == zb.MASK and TOKEN not in json.dumps(STATE.settings), "the token is masked, and encrypted at rest"
            v = STATE.version
            await zb.poll()
            assert STATE.version == v, "the same picture wakes nobody"

            Z.problems = {"11": ("1", 2, "Slow", ""), "12": ("1", 3, "High CPU", "Current: 93 %"), "13": ("2", 5, "Unavailable by ICMP ping", ""),
                          "14": ("6", 4, "Out of paper", ""), "15": ("3", 4, "Only follows", ""), "16": ("4", 4, "Which one?", "")}
            Z.dependent = {"15"}
            await zb.poll()
            z = await state()
            got = {p["id"]: [o["key"] for o in p["objs"]] for p in z["problems"]}
            assert set(got) == {"12", "13", "14", "16"}, got
            assert got["12"] == ["DC-ISMAILIA01-FW01", "DC-ISMAILIA01-FW02"], "both members behind one address"
            assert got["14"] == [] and got["16"] == [], "a host that is not here, and a name that is at many sites"
            assert z["objects"]["DC-SUEZ01-A-SW01"]["level"] == 5 and z["objects"]["DC-ISMAILIA01-FW01"]["level"] == 3
            print("risks: ok")

            # --- Zabbix answers for what this server cannot reach
            await engine.ping_devices()
            fw, sw = STATE.devices["DC-ISMAILIA01-FW01"], STATE.devices["DC-SUEZ01-A-SW01"]
            assert fw["ping_ok"] and fw["ping_by"] == "zabbix" and fw["rtt"] == 4.0 and fw["loss"] == 0
            assert not sw["ping_ok"], "but not when it cannot reach it either"
            STATE.settings["zabbix"]["trust_ping"] = False
            await engine.ping_devices()
            assert not STATE.devices["DC-ISMAILIA01-FW01"]["ping_ok"], "and only when it is asked to"
            STATE.settings["zabbix"]["trust_ping"] = True
            print("reach through Zabbix: ok")

            # --- one device, acknowledge, a wrong match put right
            d = (await c.get("/api/zabbix/object/DC-ISMAILIA01-FW01")).json()
            assert [p["severity"] for p in d["problems"]] == ["Warning", "Average"] and d["items"] and d["events"][0]["over"]
            assert (await c.get("/api/zabbix/object/BR-KAP01-SW01")).json() == {"known": False}
            assert (await c.post("/api/zabbix/problems/12/ack", json={"note": "on it"})).status_code == 200
            assert Z.acks == ["12"] and Z.message == "admin (NetTwin): on it", Z.message
            assert next(p for p in (await state())["problems"] if p["id"] == "12")["acked"]
            assert (await c.post("/api/zabbix/problems/999/ack", json={})).status_code == 400
            assert (await c.put("/api/zabbix/map", json={"host": "Printer", "target": "nowhere"})).status_code == 400
            assert (await c.put("/api/zabbix/map", json={"host": "Printer", "target": "BR-MARINA01-A-SW01"})).status_code == 200
            await until(lambda z: any(p["id"] == "14" and p["objs"] for p in z["problems"]))
            assert (await c.put("/api/zabbix/map", json={"host": "Printer", "target": "-"})).status_code == 200
            await until(lambda z: all(p["id"] != "14" for p in z["problems"]))
            print("acknowledge and matching: ok")

            # --- the token stays where it was given
            r = await c.put("/api/settings", json={"zabbix": {"url": moved, "token": zb.MASK}})
            assert r.status_code == 400 and "again" in r.json()["detail"], "a new address needs the token again"
            assert (await c.post("/api/zabbix/test", json={"url": moved, "token": zb.MASK})).json()["ok"] is False
            assert (await c.post("/api/zabbix/test", json={"url": url, "token": zb.MASK})).json()["ok"], "the same address does not"
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=m.app), base_url="http://t") as e:
                await e.post("/api/login", json={"username": "eye", "password": "viewer-pass"})
                assert (await e.get("/api/zabbix/status")).status_code == 200
                for what in (e.post("/api/zabbix/problems/13/ack", json={}), e.post("/api/zabbix/test", json={}), e.put("/api/zabbix/map", json={})):
                    assert (await what).status_code == 403, "a viewer only looks"
            print("who may do what: ok")

            # --- silence has to mean "all is well", never "nobody is looking"
            Z.down = True
            for n in range(3):
                try:
                    await zb.poll()
                except zb.ZabbixError as x:
                    zb.failed(x)
                assert (await state())["ok"] is (n < 2), "one lost answer is not an outage, three are"
            z = await state()
            assert "502" in z["error"] and z["problems"], "the last picture stays, and is called old"
            assert zb.vouches(["DC-ISMAILIA01-FW01"]) is None
            # what only Zabbix can reach is unknown then, not down: no alert for every firewall
            STATE.groups.clear()
            for d in STATE.devices.values():
                d.update(fails=0, ping_ok=None)
            for _ in range(4):
                await engine.ping_devices()
            await engine.evaluate()
            assert STATE.devices["DC-ISMAILIA01-FW01"]["status"] == "unknown"

            async def one(ips, **kw):  # this one answers by itself, then dies
                return {ip: ((True, 2.0, 0.0) if ip == "100.125.0.1" else (False, None, 1.0)) for ip in ips}
            poller.ping_many = one
            await engine.ping_devices()
            poller.ping_many = nobody
            for _ in range(3):
                await engine.ping_devices()
            await engine.evaluate()
            assert STATE.devices["DC-ISMAILIA01-CE01"]["status"] in ("down", "unreachable"), "what this server reached itself is still judged"
            Z.down = False
            await zb.poll()
            await engine.ping_devices()
            await engine.evaluate()
            assert STATE.devices["DC-ISMAILIA01-FW01"]["status"] == "up", "and is known again with the first answer"
            assert (await state())["ok"] is True and (await state())["error"] is None
            Z.stale = 5000
            try:
                await zb.poll()
                raise SystemExit("a stopped zabbix-server went unnoticed")
            except zb.ZabbixError as x:
                assert "minutes old" in str(x)
            Z.stale = 0
            Z.problems = {}
            await zb.poll()
            assert (await state())["problems"] == [], "resolved: the marks go"
            r = await c.put("/api/settings", json={"zabbix": {"enabled": False}})
            await until(lambda z: z == {"on": False})
            assert STATE.settings["zabbix"]["token"].startswith("enc:"), "switched off, not forgotten"
            print("contact lost and found: ok")
    srv.shutdown()
    red.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
