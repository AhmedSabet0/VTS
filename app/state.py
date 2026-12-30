"""Live state in memory. Rebuilt from the topology at start-up; the database keeps history."""

import asyncio
import datetime as dt


def now():
    return dt.datetime.now(dt.timezone.utc)


class State:
    def __init__(self):
        self.devices = {}   # name -> live record
        self.hosts = {}     # host key -> live record
        self.groups = {}    # poll group -> counters and ping streak
        self.cfg = {}       # name -> plain device config (ip, snmp, flags)
        self.host_cfg = {}  # host key -> ping on/off
        self.settings = {}
        self.version = 0    # bumps on every change, the UI polls it
        self.tunnels = {}   # SD-WAN tunnel key -> state, loss, latency, jitter
        self.sdwan = {"ok": None, "error": None, "devices": {}}
        self.zabbix = {"on": False, "ok": None, "problems": [], "objects": {}}  # see app/zabbix.py
        self.port_hist = {}  # (device, port) -> recent (util, err_rate, oper) samples
        self.flaps = {}     # (device, port) -> list of oper-change times
        self.watchers = set()  # one asyncio.Event per open /api/stream connection
        self.setup = {}     # first-run discovery: the last report, see app/discover.py

    def reset(self, topo):
        old = self.devices
        self.devices = {}
        for name in topo.devices:
            self.devices[name] = old.get(name) or {"status": "unknown", "fails": 0, "ports": {}}
        oldh = self.hosts
        self.hosts = {h["key"]: oldh.get(h["key"]) or {"status": "unknown", "fails": 0} for h in topo.hosts}
        self.bump()

    def bump(self):
        """A change the browser has to see now: wake every open stream."""
        self.version += 1
        for ev in list(self.watchers):
            ev.set()
        self.watchers.clear()

    def watch(self):
        """An event that is set by the next bump. One per stream, so none is lost to another."""
        ev = asyncio.Event()
        if len(self.watchers) < 200:  # a stuck client must not grow this without end
            self.watchers.add(ev)
        return ev

    def unwatch(self, ev):
        self.watchers.discard(ev)


STATE = State()

DEFAULT_SETTINGS = {
    "thresholds": {
        "ping_fails": 3, "latency_ms": 100, "loss_pct": 20, "cpu_pct": 85, "mem_pct": 90,
        "util_pct": 90, "err_per_min": 10, "host_ping_fails": 3,
    },
    "alerts": {
        "min_severity": "Average",
        "email": {"enabled": False, "host": "", "port": 25, "starttls": False, "user": "", "password": "",
                  "sender": "nettwin@localhost", "to": ""},
        "teams": {"enabled": False, "url": ""},
        "telegram": {"enabled": False, "token": "", "chat_id": ""},
        "webhook": {"enabled": False, "url": ""},
    },
    "keep": {"history_days": 7, "trend_days": 365, "log_days": 30},
    "logs": {"syslog": True, "traps": True, "trap_community": "public", "known_sources_only": False},
    "sdwan": {"enabled": False, "url": "", "user": "", "password": "", "interval": 120,
              "loss_pct": 2.0, "latency_ms": 150},
    # Risks from Zabbix at or above min_severity are marked on the map; the rest stays quiet.
    # "map" ties a Zabbix host to an object by hand: {"zabbix host": device name or host key, or "-" for none}
    "zabbix": {"enabled": False, "url": "", "token": "", "verify_tls": True, "interval": 30, "min_severity": "Average",
               "groups": "", "popup": True, "sound": False, "trust_ping": True, "map": {}},
    # The script on a domain controller sends with a token; only its hash is kept. See app/people.py.
    "ad": {"token_hash": "", "token_at": "", "keep_days": 180},
    "ai": {"enabled": False, "url": "http://ollama:11434", "model": "qwen3:14b", "api_key": "",
           "language": "ar", "auto_analyze": True, "min_severity": "Average", "timeout": 240},
    # First-run discovery: the design already carries every management IP, so the only thing a
    # fresh install is missing is the SNMP credential. See app/discover.py.
    "setup": {"auto": True, "done": False, "communities": ["public"], "snmp_port": 161,
              "timeout": 1.0, "sweep_ranges": True, "max_range_hosts": 1024},
}

SEVERITIES = ["Info", "Warning", "Average", "High", "Disaster"]
