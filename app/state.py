"""Live state in memory. Rebuilt from the topology at start-up; the database keeps history."""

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
        self.port_hist = {}  # (device, port) -> recent (util, err_rate, oper) samples
        self.flaps = {}     # (device, port) -> list of oper-change times

    def reset(self, topo):
        old = self.devices
        self.devices = {}
        for name in topo.devices:
            self.devices[name] = old.get(name) or {"status": "unknown", "fails": 0, "ports": {}}
        oldh = self.hosts
        self.hosts = {h["key"]: oldh.get(h["key"]) or {"status": "unknown", "fails": 0} for h in topo.hosts}
        self.bump()

    def bump(self):
        self.version += 1


STATE = State()

DEFAULT_SETTINGS = {
    "thresholds": {
        "ping_fails": 3, "latency_ms": 100, "loss_pct": 20, "cpu_pct": 85, "mem_pct": 90,
        "util_pct": 90, "err_per_min": 10, "host_ping_fails": 3,
    },
    "alerts": {
        "min_severity": "Average",
        "email": {"enabled": False, "host": "", "port": 25, "starttls": False, "user": "", "password": "",
                  "sender": "vtsmon@localhost", "to": ""},
        "teams": {"enabled": False, "url": ""},
        "telegram": {"enabled": False, "token": "", "chat_id": ""},
        "webhook": {"enabled": False, "url": ""},
    },
    "keep": {"history_days": 7, "trend_days": 365, "log_days": 30},
    "logs": {"syslog": True, "traps": True, "trap_community": "public", "known_sources_only": False},
    "sdwan": {"enabled": False, "url": "", "user": "", "password": "", "interval": 120,
              "loss_pct": 2.0, "latency_ms": 150},
    "ai": {"enabled": False, "url": "http://ollama:11434", "model": "qwen3:14b", "api_key": "",
           "language": "ar", "auto_analyze": True, "min_severity": "Average", "timeout": 240},
}

SEVERITIES = ["Info", "Warning", "Average", "High", "Disaster"]
