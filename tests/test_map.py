"""The map tiles: what may be fetched, what is kept, and what is left when there is no internet.

    MAP_CACHE_DIR and the provider addresses point at a throw-away folder and a local stand-in,
    so this runs without internet:  python tests/test_map.py
"""

import asyncio
import http.server
import os
import sys
import tempfile
import threading

HITS = []
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
JPG = b"\xff\xd8\xff" + b"0" * 64
MODE = {"answer": "image"}


class Provider(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        HITS.append(self.path)
        body = b"<html>sign in</html>" if MODE["answer"] == "login" else PNG if "/dem/" in self.path else JPG
        self.send_response(200)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{srv.server_port}"
os.environ.update(MAP_CACHE_DIR=tempfile.mkdtemp(), MAP_ONLINE="1", NO_PROXY="127.0.0.1", no_proxy="127.0.0.1",
                  MAP_SAT_URL=base + "/sat/{z}/{x}/{y}", MAP_DEM_URL=base + "/dem/{z}/{x}/{y}")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import basemap  # noqa: E402

FAILED = []


def check(name, ok):
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        FAILED.append(name)


async def main():
    x, y = basemap.tile_of(32.32, 30.6, 12)
    a = await asyncio.gather(*(basemap.tile("sat", 12, x, y) for _ in range(10)))
    check("ten browsers, one download", len(HITS) == 1 and all(r and r[0] == JPG for r in a))
    r = await basemap.tile("sat", 12, x, y)
    check("the second look comes from the disk", r[2] == "cache" and len(HITS) == 1)
    n = len(HITS)
    far = [await basemap.tile("sat", 12, *basemap.tile_of(2.35, 48.85, 12)),  # Paris
           await basemap.tile("sat", 19, 300000, 200000), await basemap.tile("sat", 12, -1, 5), await basemap.tile("other", 9, 1, 1)]
    check("nothing outside the canal zone is ever asked for", far == [None] * 4 and len(HITS) == n)
    MODE["answer"] = "login"
    r = await basemap.tile("sat", 12, x + 1, y)
    check("a proxy's login page is not kept as a tile", r is None and not os.path.exists(basemap._path("sat", 12, x + 1, y)))
    n = len(HITS)
    await basemap.tile("sat", 12, x + 2, y)
    check("a provider that fails is left alone for a while", len(HITS) == n)
    check("what is on the disk still works then", (await basemap.tile("sat", 12, x, y))[2] == "cache")
    MODE["answer"] = "image"
    bx, by = basemap.tile_of(31.85, 31.5, 12)
    many = await asyncio.gather(*(basemap.tile("base", 12, bx + i, by + j) for i in range(12) for j in range(20)))
    check("the built-in map answers a burst without a gap", all(r and r[0][:3] == b"\xff\xd8\xff" for r in many))
    info = await basemap.info()
    check("the browser is told what there is", info["base"]["available"] and info["dem"]["available"])
    check("every site has a position", len(basemap.site_points()) == 22)
    ok = basemap.clean_site("BR-KAP", {"lat": "30.94391234", "lon": 32.3239})
    check("a position is rounded and marked exact", ok == {"lat": 30.943912, "lon": 32.3239, "exact": True})
    bad = 0
    for key, body in (("BR-KAP", {"lat": 3, "lon": 32}), ("../x", {"lat": 30, "lon": 32}), ("BR-KAP", {"lat": "a", "lon": 1}), ("BR-KAP", {})):
        try:
            basemap.clean_site(key, body)
        except ValueError:
            bad += 1
    check("a bad position is refused", bad == 4)


asyncio.run(main())
sys.exit(1 if FAILED else 0)
