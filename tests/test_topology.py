"""The topology as it is loaded, and which firewall of a pair an SNMP read is about.

    python tests/test_topology.py
"""

import os
import re
import sys

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:////tmp/nettwin-topology-test.db")
os.environ.setdefault("SECRET_KEY", "x" * 40)
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import poller, topo  # noqa: E402
from app.state import STATE  # noqa: E402

FAILED = []


def check(name, ok):
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        FAILED.append(name)


topo.load()
T = topo.TOPO
STATE.reset(T)

ends = [tuple(sorted([(L["a"], L["ap"]), (L["b"], L["bp"])])) for L in T.links]
check("every link once", len(ends) == len(set(ends)) and len(ends) > 100)
ports = {(d["name"], p["p"]) for d in T.devices.values() for p in d["ports"]}
check("both ends are ports the devices have", all(e in ports or not T.devices[e[0]]["ports"] for x in ends for e in x))
check("a fibre link is not a second link", topo.one_each([
    {"a": "X", "ap": "G1/1/1", "b": "Y", "bp": "G2/1/1 (SFP)"}, {"a": "Y", "ap": "G2/1/1", "b": "X", "bp": "G1/1/1 (SFP)"}]) == [
    {"a": "X", "ap": "G1/1/1", "b": "Y", "bp": "G2/1/1"}])

pair = next(m for g, m in T.poll_groups.items() if len(m) == 2 and T.devices[m[0]]["kind"] == "fw")
names = [p["p"] for p in T.devices[pair[0]]["ports"] if re.match(r"Port\d+$", p["p"])]


def read(sysname, down):
    tables = {"ifName": {str(i): n.lower() for i, n in enumerate(names)}, "ifAdmin": {str(i): 1 for i in range(len(names))},
              "ifOper": {str(i): 2 if n == down else 1 for i, n in enumerate(names)}}
    poller.apply_snmp(pair[0], pair, {"sysName": sysname, "sysUpTime": 1000}, tables, {})
    return [STATE.devices[m]["ports"].get(down, {}) for m in pair]


a, b = read(pair[0], "Port13")
check("a port down on the active firewall is down there", a.get("matched") and a.get("oper") == "down")
check("and says nothing about the same port of its partner", not b.get("matched"))
a, b = read(pair[1].lower(), "Port13")
check("after a failover the reading belongs to the partner", b.get("oper") == "down" and not a.get("matched"))
a, b = read("some-cluster-name", "Port13")
check("with a cluster name it is taken for the first unit", a.get("oper") == "down" and not b.get("matched"))
stack = next(m for m in T.poll_groups.values() if len(m) == 2 and T.devices[m[0]]["kind"] == "switch")
check("both members of a switch stack are read", poller.silent_members(stack, {"sysName": stack[0]}) == set())
sys.exit(1 if FAILED else 0)
