"""People: the accounts of the Active Directory, and where each of them signs in.

A small PowerShell script on every domain controller (tools/windows) pushes two things here: the
list of accounts, and the Security log events that say who signed in from which computer. It only
sends; NetTwin never signs in to the directory, holds no domain password, and opens no connection
to a controller. The same script on a workstation adds what a controller cannot see: the sign-out,
the locked screen and, if wanted, the programs that were started.

What each source can and cannot say:

  dc   4768/4771  a computer asked the controller to check a password: who, from which address,
                  and whether it was right. There is no event for the end of the session, and
                  Windows asks again by itself about every ten hours.
  pc   4624/4634  the session itself on that computer, from sign-in to sign-out
  dev  syslog     sign-ins to switches, routers and FortiGates; these give a name and nothing else

Only administrators can read any of it, and opening somebody's page is written to the audit log.
"""

import asyncio
import collections
import datetime as dt
import hashlib
import hmac
import logging
import random
import re
import secrets

from sqlalchemy import delete, func, select, update

from . import config, topo
from .db import Person, Session, Setting, SignIn
from .state import STATE, now

log = logging.getLogger("nettwin.people")
MAX_EVENTS = 1000          # in one push
SOURCES = {}               # computer -> {role, ip, seen, last, events, version, error}
DIRECTORY = {"at": None, "users": 0, "domain": "", "netbios": "", "by": ""}
_queue = []                # events of network devices, waiting for the database
QUIET = 300                # seconds without a word after which a source counts as lost


# --------------------------------------------------------------------------- the token
def new_token():
    return secrets.token_hex(24)  # letters and digits only: a token that starts with "-" is an option to PowerShell


def token_hash(tok):
    return hashlib.sha256(tok.encode()).hexdigest()


def token_ok(header):
    want = (STATE.settings.get("ad") or {}).get("token_hash") or ""
    got = str(header or "")
    got = got[7:].strip() if got[:7].lower() == "bearer " else ""
    return bool(want) and bool(got) and hmac.compare_digest(want, token_hash(got))


# --------------------------------------------------------------------------- which computer
_idx = {"of": None, "ip": {}, "name": {}}


def _index():
    """Every address and every name of the topology and the IP list -> (key, name, site)."""
    T = topo.TOPO
    stamp = (id(T.hosts), id(STATE.cfg))
    if _idx["of"] == stamp:
        return _idx
    ips, names = {}, {}
    for n, d in T.devices.items():
        ip = (STATE.cfg.get(n) or {}).get("ip") or d.get("ip")
        if ip:
            ips.setdefault(ip, (n, n, d["site"]))
        names.setdefault(n.upper(), (n, n, d["site"]))
    for h in T.hosts:
        ref = (h["key"], h["name"], h["site"])
        if h.get("ip"):
            ips.setdefault(h["ip"], ref)
        names.setdefault(h["name"].upper(), ref)
    for name, r in topo.ip_list().items():
        # the browser gives a machine that is in the IP list only the same key (web/net.js)
        ref = ips.get(r.get("ip")) or (f"{name}|{r.get('ip')}", name, r.get("site"))
        if r.get("ip"):
            ips.setdefault(r["ip"], ref)
        names.setdefault(name.upper(), ref)
    _idx.update(of=stamp, ip=ips, name=names)
    return _idx


def clean_ip(ip):
    ip = str(ip or "").strip()
    return ip[7:] if ip.lower().startswith("::ffff:") else ip


def short(computer):
    return str(computer or "").strip().strip("\\").split(".")[0].upper()


def place(ip="", computer=""):
    """-> {key, host, site, ip}. The address wins: it is what the packet really came from."""
    x, ip, nm = _index(), clean_ip(ip), short(computer)
    ref = x["ip"].get(ip) if ip else None
    if not ref and nm:
        ref = x["name"].get(nm)
    if ref:
        return {"host_key": ref[0], "host": ref[1], "site": ref[2], "ip": ip}
    return {"host_key": None, "host": nm or ip, "site": None, "ip": ip}


# --------------------------------------------------------------------------- Windows events
SYSTEM_NAMES = {"", "-", "system", "local service", "network service", "anonymous logon", "iusr"}
SYSTEM_DOMAINS = {"NT AUTHORITY", "WINDOW MANAGER", "FONT DRIVER HOST", "NT SERVICE", "IIS APPPOOL", "NT VIRTUAL MACHINE"}
KRB = {"0x6": "No such account", "0x12": "The account is disabled, expired or locked", "0x17": "The password has expired",
       "0x18": "Wrong password", "0x25": "The clock of the computer is too far off", "0xc": "Not allowed from this computer or at this hour"}
NT = {"0xc000006a": "Wrong password", "0xc0000064": "No such account", "0xc0000234": "The account is locked",
      "0xc0000072": "The account is disabled", "0xc0000071": "The password has expired", "0xc0000193": "The account has expired",
      "0xc000006f": "Not allowed at this hour", "0xc0000070": "Not allowed at this computer", "0xc000015b": "Not allowed to sign in this way",
      "0xc0000224": "The password has to be changed first", "0xc0000133": "The clock of the computer is too far off"}
LOGON = {"2": "console", "10": "rdp", "11": "cached", "12": "rdp"}
SESSION = {4608, 4624, 4625, 4634, 4647, 4688, 4778, 4779, 4800, 4801}
CHANGED = {4720: "Account created", 4722: "Account enabled", 4723: "Password changed", 4724: "Password reset", 4725: "Account disabled",
           4726: "Account deleted", 4767: "Account unlocked"}
JOINED = {4728: 1, 4732: 1, 4756: 1, 4729: 0, 4733: 0, 4757: 0}


def is_person(name, domain=""):
    n = str(name or "").strip().lower()
    return not (n in SYSTEM_NAMES or n.endswith("$") or re.match(r"(dwm|umfd)-\d+$", n) or str(domain or "").upper() in SYSTEM_DOMAINS)


def account(name, domain="", computer="", role="pc"):
    """-> (id, name). An account of the computer itself is not the domain account of the same name."""
    name, domain = str(name or "").strip(), str(domain or "").strip()
    if "\\" in name:
        domain, name = name.split("\\", 1)
    name = name.split("@")[0]
    if role == "pc" and domain and domain.upper() == short(computer):
        return f"{short(computer)}\\{name}".lower(), f"{short(computer)}\\{name}"
    return name.lower(), name


def _reason(table, *codes):
    for c in codes:
        c = str(c or "").strip().lower()
        if c and c not in ("0x0", "0x00000000"):
            if c.startswith("0x"):
                c = hex(int(c, 16)) if re.fullmatch(r"0x[0-9a-f]+", c) else c
            return table.get(c, f"Refused, code {c}")
    return "Refused"


def read_event(e, role):
    """One event of the Security log as the script sends it -> a row for `signins`, or None when it
    is about a machine, a service, or says nothing about a person."""
    try:
        eid, d = int(e["id"]), {str(k): str(v if v is not None else "") for k, v in (e.get("data") or {}).items()}
        ts = dt.datetime.fromisoformat(str(e["time"]).replace("Z", "+00:00"))
    except (KeyError, TypeError, ValueError):
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=dt.timezone.utc)
    pc = str(e.get("computer") or "")
    if eid in SESSION:  # a session at that computer, also when the computer is a domain controller
        role = "pc"
    user, dom = d.get("TargetUserName", ""), d.get("TargetDomainName", "")
    by = d.get("SubjectUserName", "")
    here = place("", pc)
    row = {"ts": ts, "src": role, "via": "", "logon": "", "frm": "", "detail": "", **here}

    def done(kind, name=user, domain=dom, **kw):
        if not is_person(name, domain):
            return None
        who, nm = account(name, domain, pc, role)
        row.update(kind=kind, who=who, name=nm, **kw)
        row["uid"] = hashlib.sha1(f"{short(pc)}|{e.get('rec')}|{eid}|{ts.isoformat()}|{who}".encode()).hexdigest()
        return row

    if eid in (4768, 4771):
        ip = clean_ip(d.get("IpAddress"))
        if ip not in ("", "-", "::1", "127.0.0.1"):  # else somebody at the controller itself
            row.update(place(ip))
        st = d.get("Status", "").lower()
        if eid == 4768 and st in ("0x0", ""):
            return done("in", domain="", via="domain")
        return done("fail", domain="", via="domain", detail=_reason(KRB, st))
    if eid == 4776:  # NTLM: a right password here is mostly a file share, not somebody at a computer
        if d.get("Status", "").lower() in ("0x0", ""):
            return None
        return done("fail", domain="", via="ntlm", detail=_reason(NT, d.get("Status")), **place("", d.get("Workstation")))
    if eid == 4740:  # the domain field of this one holds the computer the wrong passwords came from
        return done("lockout", domain="", detail="Too many wrong passwords", **(place("", dom) if dom else here))
    if eid in CHANGED:
        who = f" by {by}" if by and by.lower() != user.lower() else " by the user" if eid == 4723 else ""
        return done("account", detail=CHANGED[eid] + who)
    if eid in JOINED:
        ref = d.get("MemberSid", "")
        cn = re.match(r"CN=((?:\\.|[^,])+)", d.get("MemberName", ""))
        name = STATE_SIDS.get(ref) or (re.sub(r"\\(.)", r"\1", cn.group(1)) if cn else "")
        return done("account", name=name, domain="", detail=f"{'Added to' if JOINED[eid] else 'Removed from'} the group {user}" + (f" by {by}" if by else ""))
    if eid == 1102:
        return done("cleared", name=by or "unknown", domain=d.get("SubjectDomainName", ""), detail="The Security log of this computer was cleared")
    if eid == 4608:
        row.update(kind="boot", who="", name="", uid=hashlib.sha1(f"{short(pc)}|{e.get('rec')}|4608|{ts.isoformat()}".encode()).hexdigest())
        return row
    lt, lid = d.get("LogonType", ""), d.get("TargetLogonId", "")
    if eid == 4624:
        if lt in ("7", "13"):
            return done("unlock", logon=lid)
        if lt not in LOGON:
            return None  # network, batch and service logons are programs, not people
        ip = clean_ip(d.get("IpAddress"))
        frm = place(ip)["host"] if LOGON[lt] == "rdp" and ip not in ("", "-", "::1", "127.0.0.1") else ""
        return done("in", via=LOGON[lt], logon=lid, frm=frm)
    if eid == 4625:
        ip = clean_ip(d.get("IpAddress"))
        frm = place(ip)["host"] if ip not in ("", "-", "::1", "127.0.0.1") else ""
        return done("fail", via=LOGON.get(lt, "network" if lt in ("3", "8") else "console"), frm=frm, detail=_reason(NT, d.get("SubStatus"), d.get("Status")))
    if eid in (4634, 4647):
        return done("out", logon=lid) if eid == 4647 or lt in LOGON else None
    if eid in (4800, 4801):
        return done("lock" if eid == 4800 else "unlock", logon=lid)
    if eid in (4778, 4779):
        frm = place(d.get("ClientAddress"), d.get("ClientName"))["host"] if d.get("ClientAddress", "").upper() not in ("", "LOCAL", "UNKNOWN", "-") else ""
        return done("unlock" if eid == 4778 else "lock", name=d.get("AccountName", ""), domain=d.get("AccountDomain", ""), via="rdp", logon=d.get("LogonID", ""), frm=frm)
    if eid == 4688:
        name, dm, lg = (user, dom, lid) if is_person(user, dom) else (by, d.get("SubjectDomainName", ""), d.get("SubjectLogonId", ""))
        return done("program", name=name, domain=dm, logon=lg, detail=(d.get("CommandLine") or d.get("NewProcessName") or "")[:1000])
    return None


STATE_SIDS = {}  # sid -> logon name, from the directory


# --------------------------------------------------------------------------- network devices
RX_DEV = [
    (re.compile(r"Login Success \[user: ?([^\]]*)\] \[Source: ?([^\]]*)\] \[localport: ?(\d+)\]", re.I), "in"),
    (re.compile(r"Login failed \[user: ?([^\]]*)\] \[Source: ?([^\]]*)\] \[localport: ?(\d+)\]", re.I), "fail"),
    (re.compile(r"User (\S+) has exited tty session \d+ ?\(([\d.]+)\)", re.I), "out"),
    (re.compile(r"Configured from \S+ by (\S+) on \S+ \(([\d.]+)\)", re.I), "config"),
    # FortiGate
    (re.compile(r"Administrator (\S+) logged in successfully from (\w+)\(([\d.]+)\)", re.I), "in"),
    (re.compile(r"Administrator (\S+) login failed from (\w+)\(([\d.]+)\)", re.I), "fail"),
    (re.compile(r"Administrator (\S+) logged out from (\w+)\(([\d.]+)\)", re.I), "out"),
    # Catalyst 1300
    (re.compile(r"New (\w+) connection for user (\S+?), source ([\d.]+).*ACCEPTED", re.I), "in"),
    (re.compile(r"New (\w+) connection for user (\S+?), source ([\d.]+).*REJECTED", re.I), "fail"),
]
PORTS = {"22": "ssh", "23": "telnet", "443": "https", "80": "http"}


def from_log(rec):
    """A syslog line of a network device that says who signed in to it."""
    if not rec.get("device") or rec.get("source") != "syslog":
        return
    m = kind = None
    for i, (rx, kind) in enumerate(RX_DEV):
        m = rx.search(rec["msg"])
        if m:
            break
    if not m:
        return
    if i < 2:
        name, ip, via = m.group(1), m.group(2), PORTS.get(m.group(3), "")
    elif i < 4:
        name, ip, via = m.group(1), m.group(2), ""
    elif i < 7:
        name, ip, via = m.group(1), m.group(3), m.group(2).lower()
    else:
        name, ip, via = m.group(2), m.group(3), m.group(1).lower()
    if not name.strip():
        return
    # the device gives a bare name: it is a person of the directory only if the directory has it
    dev = rec["device"]
    who = name.lower() if name.lower() in KNOWN else f"{dev}\\{name}".lower()
    ts = rec["ts"]
    _queue.append({"uid": hashlib.sha1(f"{dev}|{ts.isoformat()}|{rec['msg']}".encode()).hexdigest(), "ts": ts, "kind": kind, "who": who,
                   "name": name if who in KNOWN else f"{dev}\\{name}", "host_key": dev, "host": dev, "site": rec.get("site"), "ip": ip, "via": via, "src": "dev",
                   "logon": "", "frm": place(ip)["host"], "detail": "Changed the configuration" if kind == "config" else "Refused" if kind == "fail" else "", "demo": False})


# --------------------------------------------------------------------------- storing
KNOWN = set()    # logon names of the directory


async def store(rows):
    """Add what is new. The same event may arrive twice: after a lost answer the script sends again."""
    if not rows:
        return 0
    rows = list({r["uid"]: r for r in rows}.values())
    async with Session() as s:
        have = set()
        ids = [r["uid"] for r in rows]
        for i in range(0, len(ids), 400):
            have |= set((await s.execute(select(SignIn.uid).where(SignIn.uid.in_(ids[i:i + 400])))).scalars())
        new = [SignIn(**{"demo": False, **r}) for r in rows if r["uid"] not in have]
        for r in new:  # PostgreSQL refuses a text that is longer than its column
            for k, n in (("name", 160), ("who", 160), ("host", 120), ("frm", 140), ("ip", 64), ("via", 16), ("logon", 24)):
                setattr(r, k, (getattr(r, k) or "")[:n])
        s.add_all(new)
        await s.commit()
    return len(new)


async def store_directory(users, domain, by):
    """The whole list replaces the one before it. Who is not in it any more is marked, not removed."""
    seen = {}
    for u in users:
        nm = str(u.get("sam") or "").strip()
        if not nm or nm.endswith("$"):
            continue
        seen[nm.lower()] = {"name": nm[:120], "display": str(u.get("display") or "")[:160], "dept": str(u.get("dept") or "")[:120],
                            "title": str(u.get("title") or "")[:120], "sid": str(u.get("sid") or "")[:80],
                            "groups": [str(g)[:120] for g in (u.get("groups") or [])][:80], "enabled": bool(u.get("enabled", True)),
                            "locked": bool(u.get("locked")), "admin": bool(u.get("admin")), "gone": False, "demo": False}
    if not seen:
        return 0
    async with Session() as s:
        old = {p.id: p for p in (await s.execute(select(Person))).scalars()}
        for i, v in seen.items():
            p = old.get(i)
            if p:
                for k, x in v.items():
                    if getattr(p, k) != x:
                        setattr(p, k, x)
            else:
                s.add(Person(id=i[:120], **v))
        for i, p in old.items():
            if i not in seen and not p.gone:
                p.gone = True
        await s.commit()
    DIRECTORY.update(at=now(), users=len(seen), domain=str(domain.get("dns") or ""), netbios=str(domain.get("netbios") or ""), by=by)
    _learn(seen.items())
    return len(seen)


def _learn(items):
    KNOWN.clear()
    STATE_SIDS.clear()
    for i, v in items:
        KNOWN.add(i)
        if v["sid"]:
            STATE_SIDS[v["sid"]] = v["name"]


async def ingest(body, ip):
    """One push of the script. Real data ends the demonstration."""
    pc, role = short(body.get("computer")), "dc" if body.get("role") == "dc" else "pc"
    if not pc:
        raise ValueError("The computer did not say its name")
    if Demo.on:
        await Demo.stop()
    # Windows PowerShell 5.1 now and then writes an array as {"value": [...], "Count": n}
    arr = lambda x: x.get("value") if isinstance(x, dict) and "value" in x else x  # noqa: E731
    events, users = arr(body.get("events")) or [], arr(body.get("users"))
    if not isinstance(events, list) or users is not None and not isinstance(users, list):
        raise ValueError("events and users have to be lists")
    events = [e for e in events[:MAX_EVENTS] if isinstance(e, dict)]
    users = [u for u in users or [] if isinstance(u, dict)]
    if users:
        await store_directory(users, body.get("domain") or {}, pc)
    rows = [r for r in (read_event(e, role) for e in events) if r]
    n = await store(rows)
    src = SOURCES.setdefault(pc, {"events": 0, "last": None})
    src.update(role=role, ip=ip, seen=now(), version=str(body.get("version") or "")[:20], error=str(body.get("error") or "")[:300],
               programs=bool(body.get("programs")))
    src["events"] += n
    if rows:
        src["last"] = max([r["ts"] for r in rows] + ([src["last"]] if src["last"] else []))
    return {"ok": True, "stored": n, "read": len(events)}


async def _load():
    """After a restart: what is known, and who was sending."""
    async with Session() as s:
        if not config.DEMO_MODE:  # the made-up people of a trial do not belong in a real record
            await s.execute(delete(SignIn).where(SignIn.demo.is_(True)))
            await s.execute(delete(Person).where(Person.demo.is_(True)))
            await s.commit()
        ps = (await s.execute(select(Person).where(Person.gone.is_(False)))).scalars().all()
        saved = await s.get(Setting, "ad_sources")
    _learn([(p.id, {"sid": p.sid, "name": p.name}) for p in ps])
    for pc, v in ((saved.value if saved else None) or {}).get("sources", {}).items():
        SOURCES[pc] = {**v, "seen": dt.datetime.fromisoformat(v["seen"]), "last": dt.datetime.fromisoformat(v["last"]) if v.get("last") else None}
    d = ((saved.value if saved else None) or {}).get("directory")
    if d:
        DIRECTORY.update(d, at=dt.datetime.fromisoformat(d["at"]) if d.get("at") else None)
    return bool(ps)


async def _save_sources():
    if not SOURCES or Demo.on:
        return
    val = {"sources": {k: {**v, "seen": v["seen"].isoformat(), "last": v["last"].isoformat() if v.get("last") else None} for k, v in SOURCES.items()},
           "directory": {**DIRECTORY, "at": DIRECTORY["at"].isoformat() if DIRECTORY["at"] else None}}
    async with Session() as s:
        r = await s.get(Setting, "ad_sources")
        if r:
            r.value = val
        else:
            s.add(Setting(key="ad_sources", value=val))
        await s.commit()


async def loop():
    try:
        real = await _load()
        async with Session() as s:
            real = real and not (await s.execute(select(func.count()).select_from(Person).where(Person.demo.is_(True)))).scalar()
        if config.DEMO_MODE and not real and not SOURCES:
            await Demo.start()
    except Exception:
        log.exception("people")
    n = 0
    while True:
        await asyncio.sleep(2)
        n += 1
        try:
            if _queue:
                batch, _queue[:] = _queue[:], []
                await store(batch)
            if Demo.on and n % 15 == 0:
                await Demo.tick()
            if n % 60 == 0:
                await _save_sources()
        except Exception:
            log.exception("people")


async def purge(s):
    days = int((STATE.settings.get("ad") or {}).get("keep_days") or 180)
    await s.execute(delete(SignIn).where(SignIn.ts < now() - dt.timedelta(days=max(1, days))))


# --------------------------------------------------------------------------- reading
def _utc(t):
    return t.replace(tzinfo=dt.timezone.utc) if t is not None and t.tzinfo is None else t


def _iso(t):
    return _utc(t).isoformat() if t else None


NEAR = dt.timedelta(minutes=3)


def tidy(rows):
    """Newest first. The controller and the computer both report one sign-in, an administrator gets
    two sessions for one sign-in, and a sign-out is written twice: show each of them once."""
    out, ins = [], {}
    pcs = [r for r in rows if r.src == "pc" and r.kind in ("in", "unlock", "fail")]
    by = collections.defaultdict(list)
    for r in pcs:
        by[(r.who, r.host)].append(_utc(r.ts))
    for r in sorted(rows, key=lambda r: (_utc(r.ts), r.id)):
        t, k = _utc(r.ts), (r.who, r.host, r.kind)
        if r.src == "dc" and r.kind in ("in", "fail") and any(abs(t - x) <= NEAR for x in by.get((r.who, r.host), ())):
            continue
        if r.kind in ("in", "out", "lock", "unlock") and k in ins and t - ins[k] <= (NEAR if r.src == "dc" else dt.timedelta(seconds=5)):
            ins[k] = t
            continue
        ins[k] = t
        out.append(r)
    return out[::-1]


def open_sessions(rows):
    """Who is signed in now, from what the computers themselves reported. rows: src 'pc', any order."""
    on = {}
    for r in sorted((r for r in rows if r.src == "pc"), key=lambda r: (_utc(r.ts), r.id)):
        host = r.host_key or r.host
        if r.kind == "boot":
            for k in [k for k in on if k[0] == host]:
                on.pop(k)
        elif r.kind == "in":
            on[(host, r.who, r.logon)] = {"who": r.who, "name": r.name, "host_key": r.host_key, "host": r.host, "site": r.site,
                                          "since": _utc(r.ts), "via": r.via, "frm": r.frm, "locked": False}
        elif r.kind == "out":
            on.pop((host, r.who, r.logon), None)
        elif r.kind in ("lock", "unlock"):
            for k, v in on.items():
                if k[0] == host and k[1] == r.who:
                    v["locked"] = r.kind == "lock"
    best = {}
    for (host, who, _), v in on.items():
        if (host, who) not in best or v["since"] < best[(host, who)]["since"]:
            best[(host, who)] = v
    out = []
    for v in best.values():
        st = (STATE.hosts.get(v["host_key"]) or {}).get("status")
        out.append({**v, "since": v["since"].isoformat(), "off": st == "down"})
    return sorted(out, key=lambda v: v["since"], reverse=True)


def event_json(r):
    return {"id": r.id, "ts": _iso(r.ts), "kind": r.kind, "who": r.who, "name": r.name, "host_key": r.host_key, "host": r.host, "site": r.site,
            "ip": r.ip, "via": r.via, "src": r.src, "frm": r.frm, "detail": r.detail, "logon": r.logon}


def with_ends(rows):
    """Newest first -> JSON; a sign-in whose sign-out is known carries it, and that sign-out is folded away."""
    ends, used, boots = {}, set(), collections.defaultdict(list)
    for r in rows:
        if r.kind == "out" and r.logon:
            ends[(r.who, r.host, r.logon)] = r
        if r.kind == "boot":
            boots[r.host].append(_utc(r.ts))
    out = []
    for r in rows:
        if r.kind == "boot":
            continue
        d = event_json(r)
        if r.kind == "in" and r.src == "pc":
            e = ends.get((r.who, r.host, r.logon))
            if e and _utc(e.ts) >= _utc(r.ts):
                d["end"] = _iso(e.ts)
                used.add(e.id)
            else:
                b = [t for t in boots[r.host] if t > _utc(r.ts)]
                if b:
                    d["off_by"] = min(b).isoformat()  # it was restarted by then; the sign-out itself was never written
                else:
                    d["open"] = True
        out.append(d)
    return [d for d in out if d["id"] not in used]


async def _rows(since, *where, limit=5000):
    async with Session() as s:
        q = select(SignIn).where(SignIn.ts >= since, *where).order_by(SignIn.ts.desc(), SignIn.id.desc()).limit(limit)
        return (await s.execute(q)).scalars().all()


async def on_now():
    kinds = ("in", "out", "lock", "unlock", "boot")
    return open_sessions(await _rows(now() - dt.timedelta(days=30), SignIn.src == "pc", SignIn.kind.in_(kinds), limit=50000))


def attention(rows, on):
    """What somebody should look at, from the last day."""
    out = []
    names = {r.who: r.name for r in rows}
    lock = {}
    for r in rows:
        if r.kind == "lockout":
            lock.setdefault(r.who, r)
        elif r.kind == "cleared":
            out.append({"level": 3, "what": "cleared", "who": r.who, "name": r.name, "host": r.host, "host_key": r.host_key, "ts": _iso(r.ts),
                        "text": "cleared the Security log. What happened before it is gone from that computer."})
        elif r.kind == "account" and re.match(r"Added to the group .*(Admins|Administrators|Operators)\b", r.detail):
            out.append({"level": 2, "what": "group", "who": r.who, "name": r.name, "host": r.host, "host_key": r.host_key, "ts": _iso(r.ts), "text": r.detail[0].lower() + r.detail[1:] + "."})
    for r in lock.values():
        out.append({"level": 2, "what": "lockout", "who": r.who, "name": r.name, "host": r.host, "host_key": r.host_key, "ts": _iso(r.ts), "text": "is locked out after too many wrong passwords."})
    # a burst: five or more refusals within ten minutes, by account and by computer
    for part in ("who", "host"):
        by = collections.defaultdict(list)
        for r in rows:
            if r.kind == "fail" and getattr(r, part):
                by[getattr(r, part)].append(r)
        for k, l in by.items():
            l.sort(key=lambda r: _utc(r.ts))
            best = max((sum(1 for y in l[i:] if _utc(y.ts) - _utc(x.ts) <= dt.timedelta(minutes=10)), -i) for i, x in enumerate(l))
            if best[0] < 5 or part == "who" and k in lock:
                continue
            x = l[-best[1]]
            if part == "who":
                out.append({"level": 2, "what": "fails", "who": k, "name": names[k], "host": x.host, "host_key": x.host_key, "ts": _iso(x.ts), "text": f"was refused {best[0]} times in ten minutes."})
            elif len({y.who for y in l}) > 1:
                out.append({"level": 3, "what": "guess", "who": "", "name": "", "host": x.host, "host_key": x.host_key, "ts": _iso(x.ts),
                            "text": f"{len({y.who for y in l})} different accounts were refused from this computer. Somebody may be trying names."})
    # one account in several places: either it is shared, or somebody else has the password
    at = collections.defaultdict(dict)
    for v in on:
        at[v["who"]][v["host"]] = v
    for who, hs in at.items():
        if len(hs) > 1:
            out.append({"level": 1, "what": "shared", "who": who, "name": next(iter(hs.values()))["name"], "host": "", "host_key": None, "ts": max(v["since"] for v in hs.values()),
                        "text": f"is signed in at {len(hs)} computers at once: {', '.join(sorted(hs))}. A shared account does not say who it was."})
    return sorted(out, key=lambda x: (x["level"], x["ts"]), reverse=True)


def status():
    t = now()
    src = [{"computer": k, "role": v.get("role"), "ip": v.get("ip"), "seen": _iso(v["seen"]), "last": _iso(v.get("last")), "events": v["events"],
            "lost": (t - v["seen"]).total_seconds() > QUIET, "error": v.get("error") or "", "programs": v.get("programs", False)} for k, v in SOURCES.items()]
    return {"demo": Demo.on, "token": bool((STATE.settings.get("ad") or {}).get("token_hash")), "sources": sorted(src, key=lambda x: (x["role"] != "dc", x["computer"])),
            "directory": {**DIRECTORY, "at": _iso(DIRECTORY["at"])}, "keep_days": (STATE.settings.get("ad") or {}).get("keep_days", 180)}


def person_json(p):
    return {"id": p.id, "name": p.name, "display": p.display, "dept": p.dept, "title": p.title, "enabled": p.enabled, "locked": p.locked,
            "admin": p.admin, "gone": p.gone}


async def overview():
    day = now() - dt.timedelta(days=1)
    async with Session() as s:
        ps = (await s.execute(select(Person))).scalars().all()
        # the latest sign-in of each account
        top = select(SignIn.who, func.max(SignIn.ts).label("ts")).where(SignIn.kind == "in").group_by(SignIn.who).subquery()
        last = {}
        for r in (await s.execute(select(SignIn).join(top, (SignIn.who == top.c.who) & (SignIn.ts == top.c.ts)).where(SignIn.kind == "in"))).scalars():
            if r.who not in last or r.src == "pc":
                last[r.who] = r
    recent = await _rows(day, SignIn.kind != "program")
    on = await on_now()
    at = collections.defaultdict(list)
    for v in on:
        at[v["who"]].append(v)
    fails = collections.Counter(r.who for r in recent if r.kind == "fail")
    people = {p.id: person_json(p) for p in ps}
    for who, r in last.items():  # an account of one computer or device, or one the directory does not have
        people.setdefault(who, {"id": who, "name": r.name, "display": "", "dept": "", "title": "", "enabled": True, "locked": False, "admin": False, "gone": False,
                                "local": "\\" in who, "unknown": "\\" not in who and bool(ps)})
    for i, d in people.items():
        r = last.get(i)
        d["last"] = event_json(r) if r else None
        d["on"] = at.get(i, [])
        d["fails"] = fails.get(i, 0)
    return {"status": status(), "people": sorted(people.values(), key=lambda d: (d["last"] or {}).get("ts") or "", reverse=True), "attention": attention(recent, on)}


async def person(pid, days=14):
    pid = pid.lower()
    async with Session() as s:
        p = await s.get(Person, pid)
    since = now() - dt.timedelta(days=days)
    rows = await _rows(since, SignIn.who == pid)
    hosts = {r.host for r in rows if r.src == "pc"}
    boots = await _rows(since, SignIn.kind == "boot", SignIn.host.in_(hosts)) if hosts else []
    if not p and not rows:
        async with Session() as s:
            if not (await s.execute(select(func.count()).select_from(SignIn).where(SignIn.who == pid))).scalar():
                return None
    clean = tidy(list(rows) + list(boots))
    ev = with_ends(clean)
    used = {}
    for r in clean:
        if r.kind == "in":
            u = used.setdefault(r.host_key or r.host, {"host_key": r.host_key, "host": r.host, "site": r.site, "n": 0, "last": _iso(r.ts), "src": r.src})
            u["n"] += 1
    base = person_json(p) if p else {"id": pid, "name": rows[0].name if rows else pid, "display": "", "dept": "", "title": "", "enabled": True, "locked": False,
                                     "admin": False, "gone": False, "local": "\\" in pid, "unknown": "\\" not in pid and bool(KNOWN)}
    return {**base, "groups": p.groups if p else [], "on": [v for v in await on_now() if v["who"] == pid], "days": days,
            "used": sorted(used.values(), key=lambda u: (-u["n"], u["host"])), "events": ev[:1500], "cut": len(rows) >= 5000,
            "programs": any(v.get("programs") for v in SOURCES.values()), "status": status()}


async def at_host(key, days=30, limit=60):
    """Who used one computer or signed in to one device."""
    rows = await _rows(now() - dt.timedelta(days=days), SignIn.host_key == key, SignIn.kind != "program", limit=3000)
    ev = with_ends(tidy(rows))
    pc = any(r.src == "pc" for r in rows)
    return {"on": [v for v in await on_now() if v["host_key"] == key], "events": ev[:limit], "more": len(ev) > limit, "own": pc, "status": status()}


async def activity(days=1, q="", kind="", limit=400):
    pick = {"": ("in", "out", "fail", "lockout", "account", "config", "cleared"), "lock": ("lock", "unlock"), "fail": ("fail", "lockout"), "account": ("account", "cleared")}
    where = [SignIn.kind != "boot"] if kind == "all" else [SignIn.kind.in_(pick.get(kind, (kind,)))]
    if q:
        like = f"%{q.lower()}%"
        where.append(func.lower(SignIn.name).like(like) | func.lower(SignIn.host).like(like) | SignIn.ip.like(like) | func.lower(SignIn.detail).like(like))
    since = now() - dt.timedelta(days=days)
    rows = await _rows(since, *where, limit=5000)
    asked = {r.id for r in rows}
    # how a session ended is not subject to the search: without it a closed one would read as open
    hosts = sorted({r.host for r in rows if r.kind == "in" and r.src == "pc"})
    for i in range(0, len(hosts), 300):
        rows += [r for r in await _rows(since, SignIn.kind.in_(("out", "boot")), SignIn.host.in_(hosts[i:i + 300]), limit=20000) if r.id not in asked]
    ev = [e for e in with_ends(tidy(rows)) if e["id"] in asked]
    return {"events": ev[:limit], "more": len(ev) > limit}


# --------------------------------------------------------------------------- demonstration
class Demo:
    """Invented people on the real workstations of the design, so the pages can be tried before a
    domain controller is connected. Every row is marked and goes when the first real one arrives."""
    on = False
    PEOPLE = [("m.adel", "Mostafa Adel", "Movement office", "VTS operator", "IS"), ("s.nabil", "Sara Nabil", "Movement office", "VTS operator", "IS"),
              ("k.fathy", "Karim Fathy", "Movement office", "Shift supervisor", "IS"), ("h.samir", "Hany Samir", "Port Said control", "VTS operator", "PS"),
              ("n.lotfy", "Nour Lotfy", "Port Said control", "VTS operator", "PS"), ("t.ragab", "Tarek Ragab", "Suez control", "VTS operator", "SU"),
              ("r.hamdy", "Rania Hamdy", "Suez control", "VTS operator", "SU"), ("y.zaki", "Yasser Zaki", "Maintenance", "Field engineer", "IS"),
              ("adm.zaki", "Yasser Zaki (admin)", "IT", "Domain administrator", "IS"), ("old.user", "Former employee", "Movement office", "", "IS")]
    seq = 0

    @classmethod
    def pcs(cls, zone):
        site = {"IS": "CC-ISMAILIA", "PS": "DC-PORTSAID", "SU": "DC-SUEZ"}[zone]
        l = [h for h in topo.TOPO.hosts if h["site"] == site and re.search(r"-WS-|-WT-|TD-|Client|Traffic Display", h["name"] + " " + str(h.get("role")))]
        return sorted(l, key=lambda h: h["name"])[:4] or [h for h in topo.TOPO.hosts if h["site"] == site][:3]

    @classmethod
    def row(cls, ts, kind, sam, h, **kw):
        cls.seq += 1
        return {"uid": hashlib.sha1(f"demo|{cls.seq}|{ts.isoformat()}".encode()).hexdigest(), "ts": ts, "kind": kind, "who": sam, "name": sam, "host_key": h["key"],
                "host": h["name"], "site": h["site"], "ip": h.get("ip") or "", "via": "", "src": "pc", "logon": "", "frm": "", "detail": "", "demo": True, **kw}

    @classmethod
    async def start(cls):
        cls.on = True
        t0, R = now(), random.Random(7)
        async with Session() as s:
            await s.execute(delete(SignIn).where(SignIn.demo.is_(True)))
            await s.execute(delete(Person).where(Person.demo.is_(True)))
            for i, (sam, name, dept, title, zone) in enumerate(cls.PEOPLE):
                s.add(Person(id=sam, name=sam, display=name, dept=dept, title=title, sid=f"S-1-5-21-0-0-0-{1100 + i}", admin=sam.startswith("adm."), enabled=sam != "old.user",
                             groups=["Domain Users"] + (["Domain Admins"] if sam.startswith("adm.") else ["VTS Operators"]), demo=True))
            await s.commit()
        rows = []
        for i, (sam, _, _, _, zone) in enumerate(cls.PEOPLE[:8]):
            l = cls.pcs(zone)
            for day in range(6, -1, -1):
                if R.random() < 0.25 and day:
                    continue
                h, n = l[(i + R.randrange(2)) % len(l)], f"0x{R.randrange(1 << 28):x}"
                a = t0 - dt.timedelta(days=day, hours=R.uniform(2, 7), minutes=R.randrange(50))
                b = a + dt.timedelta(hours=R.uniform(5, 8.4))
                rows.append(cls.row(a, "in", sam, h, via="console", logon=n))
                m = a + dt.timedelta(minutes=R.randrange(40, 100))
                if m < t0:
                    rows += [cls.row(m, "lock", sam, h, logon=n), cls.row(m + dt.timedelta(minutes=9), "unlock", sam, h, logon=n)]
                if b < t0:
                    rows.append(cls.row(b, "out", sam, h, logon=n))
        h = cls.pcs("SU")[0]
        rows += [cls.row(t0 - dt.timedelta(hours=3, minutes=6 - k), "fail", "t.ragab", h, via="domain", src="dc", detail="Wrong password") for k in range(5)]
        rows.append(cls.row(t0 - dt.timedelta(hours=3), "lockout", "t.ragab", h, src="dc", detail="Too many wrong passwords"))
        dc = {"key": None, "name": "EXAMPLE-DC01", "site": None}
        rows.append(cls.row(t0 - dt.timedelta(hours=2, minutes=50), "account", "t.ragab", dc, src="dc", detail="Account unlocked by adm.zaki"))
        rows.append(cls.row(t0 - dt.timedelta(hours=2, minutes=55), "in", "adm.zaki", cls.pcs("IS")[-1], src="dc", via="domain"))
        rows.append(cls.row(t0 - dt.timedelta(days=1, hours=4), "fail", "old.user", cls.pcs("IS")[0], src="dc", via="domain", detail=KRB["0x12"]))
        await store(rows)
        _learn([(p[0], {"sid": "", "name": p[0]}) for p in cls.PEOPLE])
        DIRECTORY.update(at=t0, users=len(cls.PEOPLE), domain="example.internal", netbios="EXAMPLE", by="DEMO")

    @classmethod
    async def tick(cls):
        """Now and then somebody locks a screen or comes back to it."""
        on = [v for v in await on_now() if v["host_key"]]
        if on and random.random() < 0.3:
            v = random.choice(on)
            await store([cls.row(now(), "unlock" if v["locked"] else "lock", v["who"], {"key": v["host_key"], "name": v["host"], "site": v["site"]})])

    @classmethod
    async def stop(cls):
        cls.on = False
        async with Session() as s:
            await s.execute(delete(SignIn).where(SignIn.demo.is_(True)))
            await s.execute(delete(Person).where(Person.demo.is_(True)))
            await s.commit()
        KNOWN.clear()
        DIRECTORY.update(at=None, users=0, domain="", netbios="", by="")
