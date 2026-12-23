"""AI agent: a local LLM (Ollama, vLLM or llama.cpp, all OpenAI-compatible) that investigates with
read-only tools over the monitor's data and explains the root cause in plain language.

The model never sees the network directly and cannot change anything. It only calls the tools
below, and every answer has to rest on what they return.
"""

import asyncio
import datetime as dt
import json
import logging
import re
import time

import httpx
from sqlalchemy import desc, select

from . import logs, rca, topo
from .db import Finding, Session
from .state import SEVERITIES, STATE, now

log = logging.getLogger("nettwin.agent")
QUEUE = asyncio.Queue()
STATUS = {"ok": None, "error": None, "model": None, "last": None, "busy": False}
MAX_STEPS = 8


def cfg():
    return STATE.settings.get("ai", {})


# --------------------------------------------------------------------------- tools
def _t(name, desc, props=None, required=()):
    return {"type": "function", "function": {"name": name, "description": desc, "parameters": {
        "type": "object", "properties": props or {}, "required": list(required)}}}


TOOLS = [
    _t("network_overview", "Current state of the whole network: devices down or cut off, open findings and incidents, "
                           "SD-WAN tunnels summary. Call this first."),
    _t("list_findings", "Correlated findings (root causes) found by the rules engine.",
       {"status": {"type": "string", "enum": ["open", "all"]}, "hours": {"type": "integer"}}),
    _t("get_finding", "Full detail and evidence of one finding.", {"id": {"type": "integer"}}, ["id"]),
    _t("search_logs", "Search syslog / SNMP trap / SD-WAN events. Newest first.",
       {"device": {"type": "string"}, "site": {"type": "string", "description": "site key like BR-BALLAH or DC-ISMAILIA"},
        "contains": {"type": "string"}, "etype": {"type": "string", "description":
                     "link_down, link_up, ospf_down, bfd_down, restart, power, config_change, auth_fail, backup_fail, mac_flap, stp, ..."},
        "max_severity": {"type": "integer", "description": "0 emergency .. 7 debug; 4 = warnings and worse"},
        "minutes": {"type": "integer", "description": "look back this many minutes (default 60)"},
        "from_time": {"type": "string", "description": "ISO time, local Cairo time accepted"},
        "to_time": {"type": "string"}, "limit": {"type": "integer"}}),
    _t("device_details", "Live status of a device: ping, CPU, memory, uptime, ports that are down, busy or with errors, "
                         "its neighbours and its recent log events.", {"name": {"type": "string"}}, ["name"]),
    _t("port_history", "Recent utilisation and errors of one port.",
       {"device": {"type": "string"}, "port": {"type": "string"}}, ["device", "port"]),
    _t("path_between", "Devices and links on the path between two devices or two sites, with the status and load of every hop.",
       {"from": {"type": "string"}, "to": {"type": "string"}}, ["from", "to"]),
    _t("sdwan_tunnels", "SD-WAN BFD tunnels with state, loss, latency and jitter. Filter by device or site.",
       {"device": {"type": "string"}, "site": {"type": "string"}, "only_problems": {"type": "boolean"}}),
    _t("what_if_down", "What a device failure cuts off and which cables move to the backup ports.",
       {"name": {"type": "string"}}, ["name"]),
    _t("host_status", "Status of a server / host by name or IP, with its switch port.", {"query": {"type": "string"}}, ["query"]),
]


def _find_dev(name):
    T = topo.TOPO
    if not name:
        return None
    if name in T.devices:
        return name
    u = name.upper()
    cands = [n for n in T.devices if u in n.upper()]
    return cands[0] if len(cands) == 1 else (min(cands, key=len) if cands else None)


def _site(key):
    T = topo.TOPO
    if not key:
        return None
    if key in T.sites:
        return key
    u = key.upper().replace(" ", "-")
    for k, s in T.sites.items():
        if u in k or u in s["name"].upper().replace(" ", "-"):
            return k
    return None


def _cairo(t):
    if t is None:
        return None
    return (t + dt.timedelta(hours=2)).strftime("%Y-%m-%d %H:%M:%S")


def _parse_time(s):
    if not s:
        return None
    try:
        t = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo is None:  # the operator speaks Cairo time
        t = t.replace(tzinfo=dt.timezone(dt.timedelta(hours=2)))
    return t.astimezone(dt.timezone.utc)


def _finding_brief(f, fid=None):
    return {"id": fid or f.get("id"), "kind": f["kind"], "severity": f["severity"], "title": f["title"],
            "root": f["root"], "site": f["site"]}


async def tool_network_overview(_):
    T = topo.TOPO
    down = [{"device": n, "site": T.devices[n]["site"]} for n, d in STATE.devices.items() if d.get("status") == "down"]
    cut = [{"device": n, "behind": d.get("cause")} for n, d in STATE.devices.items() if d.get("status") == "unreachable"]
    hosts_down = sum(1 for h in STATE.hosts.values() if h.get("status") == "down")
    tun = list(STATE.tunnels.values())
    return {"time_cairo": _cairo(now()), "devices_total": len(T.devices),
            "devices_up": sum(1 for d in STATE.devices.values() if d.get("status") == "up"),
            "devices_down": down, "devices_cut_off": cut[:30], "hosts_down": hosts_down,
            "open_findings": [_finding_brief(f) for f in rca.CACHE.values()],
            "sdwan": {"tunnels": len(tun), "down": sum(1 for t in tun if t["state"] == "down"),
                      "degraded": sum(1 for t in tun if t["state"] == "up" and (t.get("loss") or 0) >= 2)},
            "log_events_last_hour": len(logs.recent(minutes=60))}


async def tool_list_findings(a):
    if a.get("status", "open") == "open":
        return [_finding_brief(f) for f in rca.CACHE.values()]
    since = now() - dt.timedelta(hours=int(a.get("hours") or 24))
    async with Session() as s:
        rows = (await s.execute(select(Finding).where(Finding.started >= since).order_by(desc(Finding.started)).limit(50))).scalars().all()
    return [{"id": r.id, "kind": r.kind, "severity": r.severity, "title": r.title, "root": r.root, "site": r.site,
             "started_cairo": _cairo(r.started), "ended_cairo": _cairo(r.ended)} for r in rows]


async def tool_get_finding(a):
    async with Session() as s:
        r = await s.get(Finding, int(a["id"]))
    if not r:
        return {"error": "no such finding"}
    return {"id": r.id, "kind": r.kind, "severity": r.severity, "title": r.title, "root": r.root, "site": r.site,
            "started_cairo": _cairo(r.started), "ended_cairo": _cairo(r.ended), "detail": r.detail,
            "evidence": (r.evidence or [])[-25:]}


async def tool_search_logs(a):
    since = _parse_time(a.get("from_time")) or now() - dt.timedelta(minutes=int(a.get("minutes") or 60))
    until = _parse_time(a.get("to_time"))
    rows = await logs.search(device=_find_dev(a.get("device")) or a.get("device"), site=_site(a.get("site")),
                             text=a.get("contains"), etype=a.get("etype"), max_sev=a.get("max_severity"),
                             since=since, until=until, limit=min(int(a.get("limit") or 40), 80))
    return [{"time_cairo": _cairo(r.ts if r.ts.tzinfo else r.ts.replace(tzinfo=dt.timezone.utc)), "device": r.device,
             "port": r.port, "type": r.etype, "sev": r.severity, "code": r.code, "msg": r.msg[:300]} for r in rows]


async def tool_device_details(a):
    T = topo.TOPO
    n = _find_dev(a.get("name"))
    if not n:
        return {"error": f"unknown device {a.get('name')}"}
    d, ds = T.devices[n], STATE.devices[n]
    ports = []
    for p in d["ports"]:
        ps = ds.get("ports", {}).get(p["p"]) or {}
        if p.get("st") != "Active" and not ps.get("util"):
            continue
        flag = None
        if ps.get("matched") and ps.get("oper") == "down":
            flag = "DOWN"
        elif (ps.get("util") or 0) >= 70:
            flag = "BUSY"
        elif (ps.get("err_rate") or 0) > 0:
            flag = "ERRORS"
        if flag:
            ports.append({"port": p["p"], "to": p.get("dst"), "to_port": p.get("dp"), "flag": flag, "util": ps.get("util"),
                          "err_per_min": ps.get("err_rate"), "label": p.get("label")})
    return {"name": n, "kind": d["kind"], "site": d["site"], "ip": STATE.cfg.get(n, {}).get("ip"), "status": ds.get("status"),
            "cut_off_behind": ds.get("cause"), "rtt_ms": ds.get("rtt"), "loss_pct": ds.get("loss"), "cpu": ds.get("cpu"),
            "mem": ds.get("mem"), "uptime_s": ds.get("uptime"), "snmp_ok": ds.get("snmp_ok"),
            "neighbours": sorted(T.adj.get(n, ())), "ports_with_issues": ports[:30],
            "recent_logs": [{"time_cairo": _cairo(r["ts"]), "type": r["etype"], "msg": r["msg"][:200]}
                            for r in logs.recent(minutes=120, device=n)[:15]]}


async def tool_port_history(a):
    n = _find_dev(a.get("device"))
    port = a.get("port")
    if n and (n, port) not in STATE.port_hist:
        port = topo.TOPO.port_for(n, port) or port
    h = list(STATE.port_hist.get((n, port), []))
    p = topo.TOPO.port_index.get((n, port)) or {}
    return {"device": n, "port": port, "to": p.get("dst"), "samples": [
        {"time_cairo": _cairo(x["t"]), "util": x.get("util"), "in_bps": x.get("in"), "out_bps": x.get("out"),
         "errors_per_min": x.get("err"), "oper": x.get("oper")} for x in h]}


async def tool_path_between(a):
    T = topo.TOPO
    src = _find_dev(a.get("from")) or _site(a.get("from"))
    dst = _find_dev(a.get("to")) or _site(a.get("to"))
    path = T.path(src, dst) if src and dst else []
    if not path:
        return {"error": "no path found", "from": src, "to": dst}
    hops = []
    for i, n in enumerate(path):
        ds = STATE.devices[n]
        hop = {"device": n, "site": T.devices[n]["site"], "status": ds.get("status"), "rtt_ms": ds.get("rtt")}
        if i + 1 < len(path):
            L = T.link_between(n, path[i + 1])
            if L:
                mine = L["ap"] if L["a"] == n else L["bp"]
                ps = ds.get("ports", {}).get(mine) or {}
                hop["link_to_next"] = {"port": mine, "oper": ps.get("oper"), "util": ps.get("util"), "errors": ps.get("err_rate"),
                                       "label": L.get("label")}
        hops.append(hop)
    return {"from": src, "to": dst, "hops": hops}


async def tool_sdwan_tunnels(a):
    dev, site = _find_dev(a.get("device")), _site(a.get("site"))
    out = []
    for t in STATE.tunnels.values():
        if dev and dev not in (t["a"], t["b"]):
            continue
        if site and site not in (t["a_site"], t["b_site"]):
            continue
        if a.get("only_problems") and t["state"] == "up" and (t.get("loss") or 0) < 1 and (t.get("latency") or 0) < 100:
            continue
        out.append({k: t[k] for k in ("a", "color_a", "b", "color_b", "state", "loss", "latency", "jitter")})
    return {"source": "demo" if STATE.sdwan.get("demo") else "vManage", "polled": STATE.sdwan.get("polled"),
            "error": STATE.sdwan.get("error"), "tunnels": out[:60]}


async def tool_what_if_down(a):
    n = _find_dev(a.get("name"))
    if not n:
        return {"error": "unknown device"}
    p = topo.TOPO.plan(n)
    return {"device": n, "cables_to_move": [{k: s[k] for k in ("from_dev", "from_port", "to_dev", "to_port", "peer", "label")}
                                            for s in p["steps"]][:25],
            "no_backup_port": [x.get("peer") for x in p["no_spare"]][:25], "cut_off_now": p["isolated_now"][:25],
            "still_cut_after_plan": p["isolated_after"][:25]}


async def tool_host_status(a):
    T = topo.TOPO
    q = (a.get("query") or "").lower()
    out = []
    for h in T.hosts:
        if q in h["name"].lower() or q == (h.get("ip") or ""):
            hs = STATE.hosts.get(h["key"], {})
            conns = []
            for c in h["conns"]:
                ps = STATE.devices.get(c["dev"], {}).get("ports", {}).get(c["port"], {})
                conns.append({"switch": c["dev"], "port": c["port"], "switch_status": STATE.devices.get(c["dev"], {}).get("status"),
                              "port_oper": ps.get("oper")})
            out.append({"name": h["name"], "ip": h["ip"], "site": h["site"], "status": hs.get("status"), "rtt": hs.get("rtt"),
                        "connections": conns})
    return out[:15] or {"error": "no host matches"}


HANDLERS = {t["function"]["name"]: globals()[f"tool_{t['function']['name']}"] for t in TOOLS}


async def run_tool(name, args):
    fn = HANDLERS.get(name)
    if not fn:
        return {"error": f"unknown tool {name}"}
    try:
        res = await fn(args or {})
    except Exception as e:
        log.exception("tool %s", name)
        res = {"error": str(e)}
    txt = json.dumps(res, default=str, ensure_ascii=False)
    return txt if len(txt) < 7000 else txt[:7000] + " ...(truncated)"


# --------------------------------------------------------------------------- prompts
def system_prompt():
    T = topo.TOPO
    lang = cfg().get("language", "ar")
    kinds = {}
    for d in T.devices.values():
        kinds[d["kind"]] = kinds.get(d["kind"], 0) + 1
    sites = ", ".join(f"{k} ({s['name']})" for k, s in list(T.sites.items())[:40])
    language = ("Answer in Egyptian Arabic, keeping every technical term, device name, port and command in English."
                if lang == "ar" else "Answer in English.")
    return f"""You are the network operations analyst for the Suez Canal VTS network (SD-WAN on Cisco routers, Cisco switches,
FortiGate firewalls). Sites: {sites}. Devices: {kinds}. Data centres: Ismailia, Port Said, Suez; Control Center in Ismailia;
radar and branch sites connect over two SD-WAN colours, mpls and private1. Times you show must be Cairo time.

How you work:
- You only know what the tools return. Call tools to look; never guess a device state, a time or a log line.
- Start with network_overview or the finding you are asked about, then dig with search_logs, device_details, path_between, port_history, sdwan_tunnels.
- Separate the ROOT CAUSE from the SYMPTOMS: devices cut off behind a failed device, or tunnels down because their router is down, are symptoms.
- The findings engine has already correlated the data with the topology; check its conclusion against the evidence and say if you disagree and why.
- If the data is not enough, say exactly what is missing (for example: no syslog from that device) instead of inventing.
- You are read-only. Recommend actions; never claim you changed anything.

Answer format (short, for a busy NOC engineer):
1. Root cause - one or two sentences, with the device / port / cable label.
2. Evidence - the 3 to 6 facts that prove it, each with its time.
3. Impact - what is affected.
4. What to do - concrete steps in order.
5. Confidence - high / medium / low and why.
{language}"""


# --------------------------------------------------------------------------- LLM call
async def _chat(messages, tools=True):
    c = cfg()
    url = c.get("url", "").rstrip("/")
    if not url.endswith("/v1"):
        url += "/v1"
    body = {"model": c.get("model"), "messages": messages, "temperature": 0.1, "stream": False}
    if tools:
        body["tools"] = TOOLS
        body["tool_choice"] = "auto"
    headers = {"Authorization": f"Bearer {c['api_key']}"} if c.get("api_key") else {}
    async with httpx.AsyncClient(timeout=float(c.get("timeout", 240))) as cli:
        r = await cli.post(url + "/chat/completions", json=body, headers=headers)
        if r.status_code >= 400:
            raise RuntimeError(f"model server {r.status_code}: {r.text[:300]}")
        return r.json()["choices"][0]["message"]


def _strip_think(txt):
    return re.sub(r"<think>.*?</think>", "", txt or "", flags=re.S).strip()


async def investigate(question, history=None, context=None):
    """Run the tool loop. Returns {answer, trace, model, seconds}."""
    t0 = time.time()
    c = cfg()
    if not c.get("enabled") or not c.get("url") or not c.get("model"):
        return {"answer": None, "error": "AI is not configured (Settings -> AI assistant).", "trace": []}
    msgs = [{"role": "system", "content": system_prompt()}]
    for h in (history or [])[-6:]:
        if h.get("role") in ("user", "assistant") and h.get("content"):
            msgs.append({"role": h["role"], "content": h["content"][:4000]})
    msgs.append({"role": "user", "content": (context + "\n\n" if context else "") + question})
    trace = []
    STATUS["busy"] = True
    try:
        use_tools = True
        for step in range(MAX_STEPS):
            try:
                m = await _chat(msgs, tools=use_tools)
            except RuntimeError as e:
                if use_tools and ("tool" in str(e).lower() or "function" in str(e).lower()):
                    # the model cannot call tools: give it the overview up front instead
                    use_tools = False
                    ov = await run_tool("network_overview", {})
                    msgs[-1]["content"] += f"\n\nCurrent network data (tool output):\n{ov}"
                    trace.append({"tool": "network_overview", "args": {}, "note": "model without tool support"})
                    continue
                raise
            calls = m.get("tool_calls") or []
            if not calls:
                STATUS.update(ok=True, error=None, model=c.get("model"), last=now().isoformat())
                return {"answer": _strip_think(m.get("content")), "trace": trace, "model": c.get("model"),
                        "seconds": round(time.time() - t0, 1)}
            msgs.append({"role": "assistant", "content": m.get("content") or "", "tool_calls": calls})
            for call in calls:
                fn = call.get("function", {})
                try:
                    args = json.loads(fn.get("arguments") or "{}") if isinstance(fn.get("arguments"), str) else (fn.get("arguments") or {})
                except ValueError:
                    args = {}
                res = await run_tool(fn.get("name"), args)
                trace.append({"tool": fn.get("name"), "args": args, "result_chars": len(res)})
                msgs.append({"role": "tool", "tool_call_id": call.get("id", fn.get("name")), "name": fn.get("name"), "content": res})
        msgs.append({"role": "user", "content": "Stop calling tools now and give your answer from what you have."})
        m = await _chat(msgs, tools=False)
        return {"answer": _strip_think(m.get("content")), "trace": trace, "model": c.get("model"), "seconds": round(time.time() - t0, 1)}
    except Exception as e:
        STATUS.update(ok=False, error=str(e)[:300])
        log.warning("AI: %s", e)
        return {"answer": None, "error": str(e)[:300], "trace": trace}
    finally:
        STATUS["busy"] = False


async def analyze_finding(fid, notify=False):
    async with Session() as s:
        r = await s.get(Finding, fid)
        if not r:
            return None
        ctx = (f"Finding #{r.id} [{r.severity}] {r.title}\nRoot (rules engine): {r.root} at {r.site}\n"
               f"Engine explanation: {r.detail.get('summary')}\nEvidence:\n"
               + "\n".join(f"- {_cairo(dt.datetime.fromisoformat(e['ts'])) if e.get('ts') else ''} {e.get('device') or ''} "
                           f"{e.get('port') or ''} {e.get('code') or ''} {e.get('msg')}" for e in (r.evidence or [])[-20:]))
    res = await investigate("Investigate this finding and confirm or correct the root cause. Then give the answer in the required format.",
                            context=ctx)
    if res.get("answer"):
        async with Session() as s:
            r = await s.get(Finding, fid)
            r.ai_summary = res["answer"]
            r.ai_at = now()
            await s.commit()
            sev, title = r.severity, r.title
        STATE.bump()
        minsev = STATE.settings.get("alerts", {}).get("min_severity", "Average")
        if notify and SEVERITIES.index(sev) >= SEVERITIES.index(minsev):
            from . import alerts
            asyncio.create_task(alerts.send(f"[{sev}] {title} (AI analysis)", res["answer"]))
    return res


def on_new_finding(f):
    c = cfg()
    if c.get("enabled") and c.get("auto_analyze") and f.get("id") and \
            SEVERITIES.index(f["severity"]) >= SEVERITIES.index(c.get("min_severity", "Average")):
        QUEUE.put_nowait(f["id"])


async def worker():
    while True:
        fid = await QUEUE.get()
        try:
            await analyze_finding(fid, notify=True)
        except Exception:
            log.exception("AI analysis of finding %s", fid)


async def test_model():
    c = cfg()
    url = c.get("url", "").rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=15) as cli:
            r = await cli.get((url if url.endswith("/v1") else url + "/v1") + "/models",
                              headers={"Authorization": f"Bearer {c['api_key']}"} if c.get("api_key") else {})
            models = [m.get("id") for m in r.json().get("data", [])]
        return {"ok": True, "models": models, "model_present": c.get("model") in models}
    except Exception as e:
        return {"ok": False, "error": str(e)[:300]}


rca.LISTENERS.append(on_new_finding)
