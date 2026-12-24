"""Map tiles for the Map view, served from this server only.

The browser never talks to a tile provider. It asks this module, which answers from, in order:
  1. the tile cache on disk (MAP_CACHE_DIR), so a tile is downloaded once and then works offline;
  2. the provider, when MAP_ONLINE=1 and the server has internet;
  3. nothing (404): the browser then keeps drawing the built-in map, web3d/data/basemap.mbtiles.

Layers
  sat   satellite photo, Sentinel-2 cloudless 2016 by EOX (CC BY 4.0, 10 m per pixel)
  dem   ground height, AWS Terrain Tiles in the Terrarium encoding
  base  the built-in map (or any MBTiles file named in MAP_BASE_FILE)
"""

import asyncio
import logging
import math
import os
import re
import sqlite3
import threading
import time

import httpx

from . import config

log = logging.getLogger("nettwin.map")

# lon_min, lat_min, lon_max, lat_max. Nothing outside these is ever fetched, so the endpoint
# cannot be used as a general proxy or to fill the disk.
REGION = (27.0, 25.5, 38.0, 35.0)
CANAL = (31.4, 29.2, 33.4, 31.9)
LAYERS = {
    "sat": {"url": config.MAP_SAT_URL, "min": 5, "wide": 9, "max": config.MAP_SAT_MAXZOOM, "ext": "jpg"},
    "dem": {"url": config.MAP_DEM_URL, "min": 5, "wide": 8, "max": 10, "ext": "png"},
}
MAX_BYTES = 2_000_000
OFFLINE_FOR = 90           # seconds to leave a provider alone after it could not be reached
SITE_KEY = re.compile(r"^[A-Z0-9-]{2,24}$")

_client = None
_gate = asyncio.Semaphore(6)
_busy = {}                 # path -> task, so ten browsers asking for one tile cost one download
_down = {"sat": 0.0, "dem": 0.0}
_state = {"sat": None, "dem": None}  # None = not tried yet, True/False = last answer
_base = None
_base_lock = threading.Lock()  # one connection, asked from several worker threads


class _Quiet(logging.Filter):
    """Keep hundreds of tile downloads out of the log; other httpx lines still show."""

    def filter(self, record):
        host = str(getattr(record.args[1], "host", "")) if isinstance(record.args, tuple) and len(record.args) > 1 else ""
        return not host or not any(host in L["url"] for L in LAYERS.values())


logging.getLogger("httpx").addFilter(_Quiet())


def tile_of(lon, lat, z):
    n = 2 ** z
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return x, y


def _span(box, z):
    x0, y0 = tile_of(box[0], box[3], z)
    x1, y1 = tile_of(box[2], box[1], z)
    return x0, y0, x1, y1


def allowed(layer, z, x, y):
    L = LAYERS[layer]
    if not L["min"] <= z <= L["max"]:
        return False
    x0, y0, x1, y1 = _span(REGION if z <= L["wide"] else CANAL, z)
    return x0 <= x <= x1 and y0 <= y <= y1


def _path(layer, z, x, y):
    return os.path.join(config.MAP_CACHE_DIR, layer, str(z), str(x), f"{y}.{LAYERS[layer]['ext']}")


def _read(path):
    try:
        with open(path, "rb") as fh:
            return fh.read()
    except OSError:
        return None


def _write(path, body):
    """Write beside the target and rename, so a tile cut off by a restart is never served."""
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.{os.getpid()}.part"
        with open(tmp, "wb") as fh:
            fh.write(body)
        os.replace(tmp, path)
    except OSError as exc:
        if not _write.warned:
            log.warning("The map cache %s cannot be written (%s): tiles are downloaded again each time",
                        config.MAP_CACHE_DIR, exc)
            _write.warned = True


_write.warned = False


def _is_image(body):
    return body[:3] == b"\xff\xd8\xff" or body[:8] == b"\x89PNG\r\n\x1a\n"


async def _download(layer, z, x, y, path):
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(12, connect=5), follow_redirects=True,
                                    headers={"User-Agent": "NetTwin/4 (network monitor map cache)"})
    url = LAYERS[layer]["url"].format(z=z, x=x, y=y)
    async with _gate:
        try:
            r = await _client.get(url)
        except httpx.HTTPError as exc:
            if _state[layer] is not False:
                log.info("Map layer %s is not reachable (%s): using the cache and the built-in map", layer,
                         type(exc).__name__)
            _state[layer], _down[layer] = False, time.monotonic() + OFFLINE_FOR
            return None
    if r.status_code != 200 or len(r.content) > MAX_BYTES or not _is_image(r.content):
        if r.status_code in (401, 403, 407, 429) or r.status_code >= 500 or r.status_code == 200:
            # refused, busy, or a login page from a proxy: the layer is not usable right now
            _state[layer], _down[layer] = False, time.monotonic() + OFFLINE_FOR
        return None
    _state[layer] = True
    await asyncio.to_thread(_write, path, r.content)
    return r.content


async def tile(layer, z, x, y):
    """(bytes, media type, where it came from) or None."""
    if layer == "base":
        body = await asyncio.to_thread(_base_tile, z, x, y)
        return (body, "image/png" if body[:4] == b"\x89PNG" else "image/jpeg", "built-in") if body else None
    if layer not in LAYERS or not allowed(layer, z, x, y):
        return None
    media = "image/png" if LAYERS[layer]["ext"] == "png" else "image/jpeg"
    path = _path(layer, z, x, y)
    body = await asyncio.to_thread(_read, path)
    if body:
        return body, media, "cache"
    if not config.MAP_ONLINE or not LAYERS[layer]["url"] or time.monotonic() < _down[layer]:
        return None
    task = _busy.get(path)
    if task is None:
        task = _busy[path] = asyncio.create_task(_download(layer, z, x, y, path))
        task.add_done_callback(lambda _t: _busy.pop(path, None))
    body = await asyncio.shield(task)
    return (body, media, "online") if body else None


# ---------------- built-in map ----------------
def _base_db():
    global _base
    if _base is None:
        if not os.path.isfile(config.MAP_BASE_FILE):
            return None
        _base = sqlite3.connect(f"file:{config.MAP_BASE_FILE}?mode=ro&immutable=1", uri=True, check_same_thread=False)
    return _base


def _base_tile(z, x, y):
    db = _base_db()
    if db is None or not (0 <= z <= 22):
        return None
    try:
        with _base_lock:
            r = db.execute("SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?",
                           (z, x, 2 ** z - 1 - y)).fetchone()
    except sqlite3.Error:
        return None
    return r[0] if r else None


def _base_info():
    db = _base_db()
    if db is None:
        return {"available": False}
    try:
        m = dict(db.execute("SELECT name, value FROM metadata").fetchall())
    except sqlite3.Error:
        return {"available": False}
    return {"available": True, "min": int(m.get("minzoom", 5)), "max": int(m.get("maxzoom", 12)),
            "attribution": m.get("attribution", "")}


# ---------------- what the browser needs to know ----------------
def _cached(layer):
    x, y = tile_of(32.32, 30.6, 9 if layer == "sat" else 8)
    return os.path.isfile(_path(layer, 9 if layer == "sat" else 8, x, y))


async def available(layer):
    """Is the layer worth asking for: something cached, or a provider that answers."""
    if _cached(layer):
        return True
    if not config.MAP_ONLINE or not LAYERS[layer]["url"]:
        return False
    if _state[layer] is None or (_state[layer] is False and time.monotonic() >= _down[layer]):
        z = 9 if layer == "sat" else 8
        try:
            await asyncio.wait_for(tile(layer, z, *tile_of(32.32, 30.6, z)), 6)
        except asyncio.TimeoutError:
            return False
    return bool(_state[layer])


async def info():
    sat, dem = await asyncio.gather(available("sat"), available("dem"))
    return {
        "region": REGION, "canal": CANAL,
        "sat": {"available": sat, "min": LAYERS["sat"]["min"], "wide": LAYERS["sat"]["wide"],
                "max": LAYERS["sat"]["max"], "attribution": config.MAP_SAT_ATTRIBUTION},
        "dem": {"available": dem, "min": 5, "max": LAYERS["dem"]["max"],
                "attribution": "Terrain Tiles on AWS"},
        "base": _base_info(),
    }


# ---------------- warm the cache ----------------
def plan(points):
    """The tiles a first tour of the map needs: the wide view, the canal, and close-ups of every site."""
    want = []
    for z in range(5, 10):
        x0, y0, x1, y1 = _span(REGION if z < 8 else (30.6, 28.9, 34.2, 32.2), z)
        want += [("sat", z, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    for z in (8, 9):
        x0, y0, x1, y1 = _span(CANAL if z == 9 else (30.6, 28.9, 34.2, 32.2), z)
        want += [("dem", z, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    for z in (10, 11):
        x0, y0, x1, y1 = _span((31.9, 29.7, 32.9, 31.5), z)
        want += [("sat", z, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    seen = set()
    for z, r in ((12, 0.10), (13, 0.06), (14, 0.035)):
        if z > LAYERS["sat"]["max"]:
            break
        for lon, lat in points:
            x0, y0, x1, y1 = _span((lon - r, lat - r, lon + r, lat + r), z)
            for x in range(x0, x1 + 1):
                for y in range(y0, y1 + 1):
                    if (z, x, y) not in seen:
                        seen.add((z, x, y))
                        want.append(("sat", z, x, y))
    return want


async def warm(points):
    """Fill the cache once in the background, slowly, so the map keeps working if the internet goes."""
    if not (config.MAP_ONLINE and config.MAP_PREFETCH):
        return
    await asyncio.sleep(15)
    got = 0
    for layer, z, x, y in plan(points):
        if not allowed(layer, z, x, y) or os.path.isfile(_path(layer, z, x, y)):
            continue
        while time.monotonic() < _down[layer]:
            await asyncio.sleep(OFFLINE_FOR)
        r = await tile(layer, z, x, y)
        got += bool(r and r[2] == "online")
        if _write.warned:
            return
        await asyncio.sleep(0.15)
    if got:
        log.info("Map cache filled: %d new tiles in %s", got, config.MAP_CACHE_DIR)


# ---------------- site positions ----------------
def clean_site(key, body):
    """A position typed or dragged by an admin. Raises ValueError with a message for the user."""
    if not SITE_KEY.match(key):
        raise ValueError("Unknown site")
    try:
        lat, lon = float(body["lat"]), float(body["lon"])
    except (KeyError, TypeError, ValueError):
        raise ValueError("Latitude and longitude are needed")
    if not (REGION[1] <= lat <= REGION[3] and REGION[0] <= lon <= REGION[2]):
        raise ValueError("That position is outside the map")
    return {"lat": round(lat, 6), "lon": round(lon, 6), "exact": True}


def site_points():
    """Every site position in web3d/data/geo-sites.js, as (lon, lat)."""
    path = os.path.join(config.BUNDLE_DIR, "web3d", "data", "geo-sites.js")
    try:
        with open(path, encoding="utf-8") as fh:
            txt = fh.read().split("VTS_GEO_PLACES")[0]
    except OSError:
        return []
    return [(float(lon), float(lat)) for lat, lon in re.findall(r"lat:\s*([\d.]+),\s*lon:\s*([\d.]+)", txt)]
