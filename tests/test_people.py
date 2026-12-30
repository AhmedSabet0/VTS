"""People: the accounts of the directory and who signed in where, from what a domain controller,
a workstation and a switch would send.

    pip install -r requirements.txt
    TEST_DB=postgresql+asyncpg://... runs the first part on an empty PostgreSQL database instead of SQLite

    python tests/test_people.py            also runs tests/test_forwarder.ps1 when pwsh is found

The field names and codes of the events are the ones Microsoft documents for 4624, 4768, 4771 and
the others. The reading of the accounts was run against a Samba domain controller when this was
written; neither script has run on a Windows server.
"""

import datetime as dt
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time

import httpx

ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), ".."))
bad = 0


def T(name, ok, got=None):
    global bad
    bad += not ok
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  -> {got!r}"[:900]))


def port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    return s.getsockname()[1]


def ago(minutes):
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%S.%f") + "0Z"  # Windows writes seven digits


REC = [1000]


def ev(eid, minutes, pc="SCA-DC-ISM01.vts.internal", rec=None, **data):
    REC[0] += 1
    return {"id": eid, "rec": rec or REC[0], "time": ago(minutes), "computer": pc, "data": data}


class Server:
    def __init__(self, tmp, demo="0"):
        self.port, self.udp = port(), port()
        self.url = f"http://127.0.0.1:{self.port}"
        env = dict(os.environ, DEMO_MODE=demo, ADMIN_USER="admin", ADMIN_PASSWORD="admin12345", SECRET_KEY="k" * 40, AUTO_SETUP="0", MAP_ONLINE="0",
                   DATABASE_URL=os.environ.get("TEST_DB") or f"sqlite+aiosqlite:///{tmp}/t.db", SYSLOG_PORT=str(self.udp), TRAP_PORT="0", NO_PROXY="127.0.0.1", no_proxy="127.0.0.1")
        env.pop("REMOTE_AUTH_URL", None)
        self.log = open(f"{tmp}/server.log", "a")
        self.p = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(self.port)], cwd=ROOT, env=env, stdout=self.log, stderr=self.log)
        for _ in range(120):
            try:
                if httpx.get(self.url + "/healthz", trust_env=False).status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.25)
        self.c = httpx.Client(base_url=self.url, trust_env=False, timeout=30)
        assert self.c.post("/api/login", json={"username": "admin", "password": "admin12345"}).status_code == 200

    def stop(self):
        self.p.terminate()
        self.p.wait(20)


USERS = [{"sam": "m.adel", "display": "Mostafa Adel", "dept": "Movement", "title": "Operator", "sid": "S-1-5-21-1-2-3-1102", "groups": ["VTS Operators"], "enabled": True, "locked": False, "admin": False},
         {"sam": "T.Ragab", "display": "طارق رجب", "dept": "Suez", "title": "Operator", "sid": "S-1-5-21-1-2-3-1104", "groups": [], "enabled": True, "locked": False, "admin": False},
         {"sam": "adm.zaki", "display": "Yasser Zaki", "dept": "IT", "title": "", "sid": "S-1-5-21-1-2-3-1105", "groups": ["Domain Admins"], "enabled": True, "locked": False, "admin": True}]
DOM = {"dns": "vts.internal", "netbios": "VTS"}
IS01, IS02, SU01 = "VTS-TD-IS01", "VTS-TD-IS02", "VTS-TD-SU01"   # 10.1.6.1, 10.1.6.2, 10.1.7.1 in the IP list


def main():
    tmp = tempfile.mkdtemp()
    s = Server(tmp)
    try:
        c = s.c
        # ---- the token
        T("without a token nothing gets in", httpx.post(s.url + "/api/ingest/windows", json={}, trust_env=False).status_code == 401)
        tok = c.post("/api/ad/token").json()["token"]
        T("the token is not kept, only its hash", c.get("/api/settings").json()["ad"]["token_hash"] == "********" and (os.environ.get("TEST_DB") or tok not in open(f"{tmp}/t.db", "rb").read().decode("latin1")))
        H = {"Authorization": "Bearer " + tok}

        def push(pc="SCA-DC-ISM01", role="dc", events=(), users=None, **kw):
            r = httpx.post(s.url + "/api/ingest/windows", headers=H, json={"computer": pc, "role": role, "version": "1.0", "events": list(events), "users": users, "domain": DOM, **kw}, trust_env=False, timeout=60)
            return r.json() if r.status_code == 200 else (r.status_code, r.text)

        def who(i, **kw):
            r = c.get(f"/api/people/{i}", params=kw)
            return r.json() if r.status_code == 200 else r.status_code

        def person(i):
            return next((p for p in c.get("/api/people").json()["people"] if p["id"] == i), None)

        # ---- the directory
        push(users=USERS)
        p = person("m.adel")
        T("an account has its name and department from the directory", p and (p["display"], p["dept"], p["last"]) == ("Mostafa Adel", "Movement", None), p)
        T("Arabic names arrive whole, and capitals in a logon name do not matter", person("t.ragab")["display"] == "طارق رجب", person("t.ragab"))
        st = c.get("/api/ad/status").json()
        T("the controller is in the list of sources", st["sources"][0]["computer"] == "SCA-DC-ISM01" and st["directory"]["users"] == 3 and st["directory"]["domain"] == "vts.internal", st)

        # ---- a sign-in the controller saw
        a = ev(4768, 40, TargetUserName="m.adel", TargetDomainName="VTS.INTERNAL", ServiceName="krbtgt", Status="0x0", PreAuthType="2", IpAddress="::ffff:10.1.6.1", IpPort="54393")
        T("one event is stored once", push(events=[a])["stored"] == 1 and push(events=[a, a])["stored"] == 0)
        x = person("m.adel")["last"]
        T("the address becomes the workstation of the IP list", (x["host"], x["host_key"], x["site"], x["src"]) == (IS01, f"{IS01}|10.1.6.1", "CC-ISMAILIA", "dc"), x)
        T("the controller alone does not claim somebody is still there", person("m.adel")["on"] == [], person("m.adel"))
        push(events=[ev(4768, 39, TargetUserName="VTS-TD-IS01$", Status="0x0", IpAddress="::ffff:10.1.6.1"), ev(4624, 39, TargetUserName="DWM-2", TargetDomainName="Window Manager", LogonType="2", TargetLogonId="0x1"),
                     ev(4624, 39, TargetUserName="adm.zaki", TargetDomainName="VTS", LogonType="3", TargetLogonId="0x2", IpAddress="10.1.6.2")])
        T("computers, services and file shares are not people signing in", person("adm.zaki")["last"] is None and not person("vts-td-is01$") and not person("dwm-2"))

        # ---- refusals
        push(events=[ev(4771, 30 - k, TargetUserName="t.ragab", Status="0x18", IpAddress="::ffff:10.1.7.1") for k in range(5)] + [ev(4740, 25, TargetUserName="t.ragab", TargetDomainName=SU01, SubjectUserName="SCA-DC-ISM01$"),
             ev(4768, 24, TargetUserName="nobody", Status="0x6", IpAddress="::ffff:10.1.7.1"), ev(4768, 23, TargetUserName="m.adel", Status="0x12", IpAddress="::ffff:10.1.7.1")])
        d = who("t.ragab")
        T("wrong passwords, with the reason and the place", [e["detail"] for e in d["events"] if e["kind"] == "fail"] == ["Wrong password"] * 5 and d["events"][-1]["host"] == SU01, d["events"][:2])
        att = c.get("/api/people").json()["attention"]
        T("the lockout is called out, with the computer it came from", any(x["what"] == "lockout" and x["who"] == "t.ragab" and x["host"] == SU01 for x in att), att)
        T("several names refused from one computer is called out", any(x["what"] == "guess" and x["host"] == SU01 for x in att), att)
        T("a name the directory does not have is marked", person("nobody") is None and who("nobody")["unknown"], who("nobody"))

        # ---- the workstation itself: sign-in, lock, sign-out
        pc = f"{IS01}.vts.internal"
        push(IS01, "pc", [ev(4624, 40, pc, TargetUserName="m.adel", TargetDomainName="VTS", LogonType="2", TargetLogonId="0xaa1", IpAddress="127.0.0.1"),
                          ev(4800, 20, pc, TargetUserName="m.adel", TargetDomainName="VTS", TargetLogonId="0xaa1")])
        p = person("m.adel")
        T("with the workstation reporting: signed in now, screen locked", [(o["host"], o["locked"]) for o in p["on"]] == [(IS01, True)], p["on"])
        ins = [e for e in who("m.adel")["events"] if e["kind"] == "in"]
        T("the controller and the workstation tell of one sign-in, not two", len(ins) == 1 and ins[0]["src"] == "pc" and ins[0]["open"], ins)
        push(IS01, "pc", [ev(4801, 12, pc, TargetUserName="m.adel", TargetDomainName="VTS", TargetLogonId="0xaa1"), ev(4647, 5, pc, TargetUserName="m.adel", TargetDomainName="VTS", TargetLogonId="0xaa1"),
                          ev(4634, 5, pc, TargetUserName="m.adel", TargetDomainName="VTS", TargetLogonId="0xaa1", LogonType="2")])
        d = who("m.adel")
        e = next(e for e in d["events"] if e["kind"] == "in")
        T("after the sign-out: nobody there, and the sign-in has its end", d["on"] == [] and e.get("end") and not [x for x in d["events"] if x["kind"] == "out"], d["events"][:3])

        # the power goes: no sign-out is written, the next start says so
        push(IS02, "pc", [ev(4624, 300, IS02, TargetUserName="t.ragab", TargetDomainName="VTS", LogonType="11", TargetLogonId="0xb1", IpAddress="127.0.0.1"), ev(4608, 200, IS02)])
        d = who("t.ragab")
        e = next(e for e in d["events"] if e["kind"] == "in")
        T("a restart ends a session whose sign-out was never written", d["on"] == [] and e.get("off_by") and not e.get("open") and e["via"] == "cached", e)

        # a local account with the same name is somebody else
        push(IS02, "pc", [ev(4624, 100, IS02, TargetUserName="m.adel", TargetDomainName=IS02, LogonType="2", TargetLogonId="0xc1", IpAddress="127.0.0.1")])
        T("a local account is not the domain account of that name", person("m.adel")["on"] == [] and [o["host"] for o in person(f"{IS02}\\m.adel".lower())["on"]] == [IS02], person(f"{IS02}\\m.adel".lower()))

        # RDP and programs
        push(IS02, "pc", [ev(4624, 90, IS02, TargetUserName="adm.zaki", TargetDomainName="VTS", LogonType="10", TargetLogonId="0xd1", IpAddress="10.1.7.1", ElevatedToken="%%1842"),
                          ev(4624, 90, IS02, TargetUserName="adm.zaki", TargetDomainName="VTS", LogonType="10", TargetLogonId="0xd2", IpAddress="10.1.7.1", ElevatedToken="%%1843"),
                          ev(4688, 88, IS02, SubjectUserName="adm.zaki", SubjectDomainName="VTS", SubjectLogonId="0xd1", NewProcessName="C:\\Windows\\System32\\cmd.exe", CommandLine="cmd /c whoami", TargetUserName="-", TargetDomainName="-")], programs=True)
        d = who("adm.zaki")
        ins = [e for e in d["events"] if e["kind"] == "in"]
        T("remote desktop: one sign-in, and where it came from", len(ins) == 1 and ins[0]["via"] == "rdp" and ins[0]["frm"] == SU01 and len(d["on"]) == 1, ins)
        T("a program that was started", any(e["kind"] == "program" and e["detail"] == "cmd /c whoami" for e in d["events"]), d["events"])
        push(IS01, "pc", [ev(4624, 3, pc, TargetUserName="adm.zaki", TargetDomainName="VTS", LogonType="2", TargetLogonId="0xe1", IpAddress="127.0.0.1")])
        T("one account at two computers at once is called out", any(x["what"] == "shared" and x["who"] == "adm.zaki" for x in c.get("/api/people").json()["attention"]))

        # changes to accounts, and a log that was cleared
        push(events=[ev(4728, 10, MemberName="CN=Tarek Ragab,OU=Suez,DC=vts,DC=internal", MemberSid="S-1-5-21-1-2-3-1104", TargetUserName="Domain Admins", TargetDomainName="VTS", SubjectUserName="adm.zaki"),
                     ev(4767, 9, TargetUserName="t.ragab", TargetDomainName="VTS", SubjectUserName="adm.zaki"), ev(1102, 8, SubjectUserName="adm.zaki", SubjectDomainName="VTS")])
        d = [e["detail"] for e in who("t.ragab")["events"] if e["kind"] == "account"]
        T("who was added to which group, and by whom", d == ["Account unlocked by adm.zaki", "Added to the group Domain Admins by adm.zaki"], d)
        w = [x["what"] for x in c.get("/api/people").json()["attention"]]
        T("a new administrator and a cleared log are called out, the log first", w[0] in ("cleared", "guess") and "cleared" in w and "group" in w, w)

        # ---- a switch says who signed in to it
        u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        for m in ("%SEC_LOGIN-5-LOGIN_SUCCESS: Login Success [user: adm.zaki] [Source: 10.1.6.2] [localport: 22] at 10:11:12 EET Wed Dec 30 2026",
                  "%SEC_LOGIN-4-LOGIN_FAILED: Login failed [user: root] [Source: 10.1.7.1] [localport: 23] [Reason: Login Authentication Failed] at 10:12:12 EET Wed Dec 30 2026",
                  "%SYS-5-CONFIG_I: Configured from console by adm.zaki on vty0 (10.1.6.2)"):
            u.sendto(f"<189>Dec 30 10:11:12 BR-SHALOFA-SW01 {m}".encode(), ("127.0.0.1", s.udp))
        time.sleep(4)
        h = c.get("/api/signins", params={"host": "BR-SHALOFA-SW01"}).json()["events"]
        T("sign-ins to a switch, and who changed its configuration", sorted((e["who"], e["kind"], e["via"], e["frm"]) for e in h) == [("adm.zaki", "config", "", IS02), ("adm.zaki", "in", "ssh", IS02), ("br-shalofa-sw01\\root", "fail", "telnet", SU01)], h)

        # ---- one computer
        h = c.get("/api/signins", params={"host": f"{IS01}|10.1.6.1"}).json()
        T("the page of a computer: who is on it and who was", [o["who"] for o in h["on"]] == ["adm.zaki"] and {e["who"] for e in h["events"]} == {"m.adel", "adm.zaki"} and h["own"], h)
        r = c.get("/api/signins", params={"q": "td-su01", "days": 7}).json()["events"]
        T("search in the activity", r and all("SU01" in e["host"] + e["frm"] for e in r), r[:2])
        r = [e for e in c.get("/api/signins", params={"q": "t.ragab", "kind": "in", "days": 7}).json()["events"] if e["host"] == IS02]
        T("a search does not make a closed session look open", r and r[0].get("off_by") and not r[0].get("open"), r)

        # ---- the list changes; who left keeps the history
        push(users=[x for x in USERS if x["sam"] != "m.adel"] + [{"sam": "new.one", "display": "New One", "enabled": True}])
        T("a deleted account is marked and keeps its history", person("m.adel")["gone"] and who("m.adel")["events"] and person("new.one")["display"] == "New One", person("m.adel"))

        # ---- access
        c.post("/api/users", json={"username": "viewer1", "password": "viewer12345", "role": "viewer"})
        v = httpx.Client(base_url=s.url, trust_env=False)
        v.post("/api/login", json={"username": "viewer1", "password": "viewer12345"})
        T("a viewer sees none of it", [v.get(x).status_code for x in ("/api/people", "/api/people/m.adel", "/api/signins", "/api/ad/status")] == [403] * 4)
        who("t.ragab", opened=1)
        T("opening a page is in the audit log", any(a["action"] == "people.view" and a["detail"] == "T.Ragab" for a in c.get("/api/audit").json()), c.get("/api/audit").json()[:2])
        T("rubbish is refused, not stored", push(pc="") [0] == 400 and push(events=[{"id": "x"}, {}, 5])["stored"] == 0 and httpx.post(s.url + "/api/ingest/windows", headers=H, content=b"{", trust_env=False).status_code == 400)
        T("the scripts can be fetched, and nothing else", c.get("/tools/windows/NetTwin-Forwarder.ps1").status_code == 200 and c.get("/tools/windows/..%2Fauth-generator.html").status_code == 404)
        T("days to keep: a number that makes sense", c.put("/api/settings", json={"ad": {"keep_days": 0}}).status_code == 400 and c.put("/api/settings", json={"ad": {"keep_days": 90}}).status_code == 200)
        T("and the token survives it", push()["ok"] is True, push())

        # ---- the script itself
        ps = os.environ.get("PWSH") or shutil.which("pwsh") or ("/opt/pwsh/pwsh" if os.path.exists("/opt/pwsh/pwsh") else None)
        if ps:
            w = tempfile.mkdtemp()
            r = subprocess.run([ps, "-NoProfile", "-File", os.path.join(ROOT, "tests", "test_forwarder.ps1"), "-Url", s.url, "-Token", tok, "-Work", w], capture_output=True, text=True, timeout=240)
            print("     --- tests/test_forwarder.ps1")
            print("\n".join("     " + x for x in r.stdout.strip().splitlines()))
            T("the PowerShell script", r.returncode == 0 and "FAIL" not in r.stdout and "ok " in r.stdout, r.stderr[-800:])
        else:
            print("     PowerShell is not here: tests/test_forwarder.ps1 was not run")

        # ---- a restart, and the trial data
        s.stop()
        s = Server(tmp)
        st = s.c.get("/api/ad/status").json()
        T("after a restart the history is there", s.c.get("/api/people/t.ragab").json()["events"], st)
        T("and demo people are not", not s.c.get("/api/people").json()["status"]["demo"] and s.c.get("/api/people/y.zaki").status_code == 404)
    finally:
        s.stop()

    # ---- demo first, the real domain later
    if os.environ.get("TEST_DB"):
        print("failed:", bad)
        sys.exit(1 if bad else 0)
    tmp = tempfile.mkdtemp()
    s = Server(tmp, demo="1")
    try:
        time.sleep(3)
        o = s.c.get("/api/people").json()
        T("demo: people to try the pages with", o["status"]["demo"] and len(o["people"]) >= 8 and any(p["on"] for p in o["people"]) and o["attention"], o["status"])
        tok = s.c.post("/api/ad/token").json()["token"]
        httpx.post(s.url + "/api/ingest/windows", headers={"Authorization": "Bearer " + tok}, json={"computer": "DC1", "role": "dc", "users": USERS, "domain": DOM}, trust_env=False)
        o = s.c.get("/api/people").json()
        T("the first real push removes every invented one", not o["status"]["demo"] and {p["id"] for p in o["people"]} == {"m.adel", "t.ragab", "adm.zaki"} and not o["attention"], o)
    finally:
        s.stop()
    print("failed:", bad)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
