"""API checks that need no network: the remote password policy and the real-ping guard.

    pip install -r requirements.txt
    python tests/test_api.py
"""

import asyncio
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, ROOT)

POLICY = {"body": {}, "up": True}


class Gist(BaseHTTPRequestHandler):
    """Stands in for the secret Gist: whatever POLICY holds is what the server reads."""

    def do_GET(self):
        if not POLICY["up"]:
            self.send_response(500)
            self.end_headers()
            return
        out = json.dumps(POLICY["body"]).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass


def policy(password, version=1, enabled=True, message=""):
    from app import crypto
    POLICY["body"] = {"enabled": enabled, "session_version": version, "password_hash": crypto.hash_password(password), "message": message}


async def main():
    srv = HTTPServer(("127.0.0.1", 0), Gist)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    os.environ.pop("HTTP_PROXY", None)
    os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1"
    tmp = tempfile.mkdtemp()
    os.environ.update(DEMO_MODE="1", ADMIN_USER="admin", ADMIN_PASSWORD="local-pass-1", SECRET_KEY="test-key",
                      DATABASE_URL=f"sqlite+aiosqlite:///{tmp}/t.db", SYSLOG_PORT="0", TRAP_PORT="0",
                      REMOTE_AUTH_URL=f"http://127.0.0.1:{srv.server_port}/policy.json", REMOTE_AUTH_REQUIRED="1")
    import httpx
    from app import config, main as m, remote_auth

    def forget(age=None):
        """Let the cached policy expire, as it does after REMOTE_AUTH_TTL seconds."""
        remote_auth._CACHE["ts"] = -1e9 if age is None else remote_auth._CACHE["ts"] - age

    async with m.app.router.lifespan_context(m.app):
        t = httpx.ASGITransport(app=m.app)
        async with httpx.AsyncClient(transport=t, base_url="http://test") as c:
            async def login(pw):
                return (await c.post("/api/login", json={"username": "admin", "password": pw})).status_code

            policy("first-pass-1")
            assert await login("first-pass-1") == 200, "the password in the policy signs in"
            assert await login("local-pass-1") == 401, "the local one does not while a policy is set"
            assert (await c.get("/api/me")).json()["remote_auth"] is True

            policy("second-pass-2", version=2)
            forget()
            assert (await c.get("/api/me")).status_code == 401, "a new session version signs everybody out"
            assert await login("first-pass-1") == 401, "the old password is dead"
            assert await login("second-pass-2") == 200, "the new one works without touching the server"

            policy("second-pass-2", version=2, enabled=False, message="Closed")
            forget()
            r = await c.get("/api/me")
            assert r.status_code == 401 and r.json()["detail"] == "Closed", "access can be closed"

            policy("second-pass-2", version=2)
            forget()
            assert await login("second-pass-2") == 200
            POLICY["up"] = False
            forget()
            assert (await c.get("/api/me")).status_code == 401, "required: no policy, no access"
            config.REMOTE_AUTH_REQUIRED = False
            assert (await c.get("/api/me")).status_code == 200, "not required: the last policy keeps working offline"
            print("remote password: ok")

            # an upgrade must not mix with what a browser kept from an older version: every script and
            # style of both pages carries the version in its address, and is there
            import re
            for path in ("/", "/3d/"):
                r = await c.get(path)
                assert r.status_code == 200 and r.headers["cache-control"] == "no-cache", path
                links = re.findall(r'(?:src|href)="([^"]+\.(?:js|css)[^"]*)"', r.text)
                assert len(links) > 6 and all(x.endswith("?v=" + m.build_id()) for x in links), [x for x in links if "?v=" not in x]
                for x in links:
                    assert (await c.get(x if x.startswith("/") else path + x)).status_code == 200, x
            print("versioned pages: ok")

            ip = m.topo.TOPO.hosts[0]["ip"]
            r = await c.post("/api/tools/ping", json={"ip": ip})
            assert r.status_code == 200 and r.json()["demo"] is True, r.text
            assert (await c.post("/api/tools/ping", json={"ip": "8.8.8.8"})).status_code == 400, "unknown addresses are refused"
            c.cookies.clear()
            assert (await c.post("/api/tools/ping", json={"ip": ip})).status_code == 401, "and so is a visitor"
            print("real ping guard: ok")
    srv.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
