"""Settings read from the environment (.env or process environment)."""

import json
import os
import sys


def _bool(name, default="0"):
    return os.getenv(name, default).strip().lower() in ("1", "true", "yes", "on")


FROZEN = getattr(sys, "frozen", False)
BUNDLE_DIR = sys._MEIPASS if FROZEN else os.path.realpath(os.path.join(os.path.dirname(__file__), ".."))
APP_DIR = os.path.dirname(os.path.realpath(sys.executable)) if FROZEN else BUNDLE_DIR

try:
    from dotenv import load_dotenv
    _env_path = os.path.join(APP_DIR, ".env")
    if os.path.isfile(_env_path):
        load_dotenv(_env_path, override=False)
except ImportError:
    pass


def _default_db_url():
    """nettwin.db, unless this folder already holds the database of a build from before the rename."""
    base = APP_DIR if FROZEN else "."
    name = "vtsmon.db" if os.path.isfile(os.path.join(base, "vtsmon.db")) else "nettwin.db"
    if FROZEN:
        return "sqlite+aiosqlite:///" + os.path.join(APP_DIR, name).replace(os.sep, "/")
    return f"sqlite+aiosqlite:///./{name}"


def _default_topology():
    ext = os.path.join(APP_DIR, "topology", "topology.json")
    if FROZEN and os.path.isfile(ext):
        return ext
    return os.path.join(BUNDLE_DIR, "topology", "topology.json")


DATABASE_URL = os.getenv("DATABASE_URL", _default_db_url())
SECRET_KEY = os.getenv("SECRET_KEY", "")
ADMIN_USER = os.getenv("ADMIN_USER", "admin")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")
ALL_USERS_PASSWORD = os.getenv("ALL_USERS_PASSWORD", "")
DEMO_MODE = _bool("DEMO_MODE")
COOKIE_SECURE = _bool("COOKIE_SECURE")
TOPOLOGY_FILE = os.getenv("TOPOLOGY_FILE", _default_topology())
WEB_DIR = os.path.join(BUNDLE_DIR, "web")
PING_INTERVAL = int(os.getenv("PING_INTERVAL", "30"))
SNMP_INTERVAL = int(os.getenv("SNMP_INTERVAL", "60"))
HOST_PING_INTERVAL = int(os.getenv("HOST_PING_INTERVAL", "60"))
TIMEZONE = os.getenv("TZ", "Africa/Cairo")
SYSLOG_PORT = int(os.getenv("SYSLOG_PORT", "5514"))  # compose maps 514/udp+tcp to it
TRAP_PORT = int(os.getenv("TRAP_PORT", "1162"))      # compose maps 162/udp to it
RCA_INTERVAL = int(os.getenv("RCA_INTERVAL", "20"))
# First-run discovery (app/discover.py): probe the management addresses in the design and fill
# the SNMP credentials nobody typed yet. AUTO_SETUP=0 turns it off; SETUP_COMMUNITIES is the
# candidate list to try, comma separated, in order.
AUTO_SETUP = _bool("AUTO_SETUP", "1")
SETUP_COMMUNITIES = [c.strip() for c in os.getenv("SETUP_COMMUNITIES", "").split(",") if c.strip()]
SETUP_SNMP_PORT = int(os.getenv("SETUP_SNMP_PORT", "161"))

# Map view (app/basemap.py). The browser gets every tile from this server; the server downloads
# each one once and keeps it. MAP_ONLINE=0 never leaves the network and draws the built-in map.
MAP_ONLINE = _bool("MAP_ONLINE", "1")
MAP_PREFETCH = _bool("MAP_PREFETCH", "1")
MAP_CACHE_DIR = os.getenv("MAP_CACHE_DIR", "").strip() or os.path.join(APP_DIR, "maptiles")
MAP_BASE_FILE = os.getenv("MAP_BASE_FILE", "").strip() or os.path.join(BUNDLE_DIR, "web3d", "data", "basemap.mbtiles")
MAP_SAT_URL = os.getenv("MAP_SAT_URL", "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg").strip()
MAP_SAT_MAXZOOM = int(os.getenv("MAP_SAT_MAXZOOM", "14"))
MAP_SAT_ATTRIBUTION = os.getenv("MAP_SAT_ATTRIBUTION", "").strip() or (
    '<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless</a> by '
    '<a href="https://eox.at" target="_blank" rel="noopener">EOX IT Services GmbH</a> '
    '(Contains modified Copernicus Sentinel data 2016 &amp; 2017)')
MAP_DEM_URL = os.getenv("MAP_DEM_URL", "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png").strip()


def _load_locked_remote_auth():
    path = os.path.join(BUNDLE_DIR, "remote_auth.json")
    if os.path.isfile(path):
        try:
            with open(path, encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict) and data.get("url"):
                return str(data["url"]).strip(), bool(data.get("required", True))
        except Exception:
            pass
    return "", False


_LOCKED_URL, _LOCKED_REQ = _load_locked_remote_auth()
REMOTE_AUTH_URL = _LOCKED_URL or os.getenv("REMOTE_AUTH_URL", "").strip()
REMOTE_AUTH_REQUIRED = True if _LOCKED_URL else _bool("REMOTE_AUTH_REQUIRED", "1")
REMOTE_AUTH_TTL = int(os.getenv("REMOTE_AUTH_TTL", "60"))
