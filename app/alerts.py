"""Alerts: e-mail (SMTP), Microsoft Teams, Telegram and a generic JSON webhook."""

import logging
from email.message import EmailMessage

import aiosmtplib
import httpx

from .state import STATE

log = logging.getLogger("nettwin.alerts")


def _cfg():
    return STATE.settings.get("alerts", {})


async def send(subject, body):
    a = _cfg()
    results = {}
    if a.get("email", {}).get("enabled"):
        results["email"] = await _email(a["email"], subject, body)
    if a.get("teams", {}).get("enabled"):
        results["teams"] = await _post(a["teams"]["url"], {"text": f"**{subject}**\n\n" + body.replace("\n", "  \n")})
    if a.get("telegram", {}).get("enabled"):
        t = a["telegram"]
        results["telegram"] = await _post(f"https://api.telegram.org/bot{t['token']}/sendMessage",
                                          {"chat_id": t["chat_id"], "text": f"{subject}\n\n{body}"})
    if a.get("webhook", {}).get("enabled"):
        results["webhook"] = await _post(a["webhook"]["url"], {"subject": subject, "body": body})
    return results


async def _email(e, subject, body):
    try:
        msg = EmailMessage()
        msg["From"] = e.get("sender") or "nettwin@localhost"
        msg["To"] = e.get("to")
        msg["Subject"] = subject
        msg.set_content(body)
        await aiosmtplib.send(msg, hostname=e["host"], port=int(e.get("port") or 25),
                              start_tls=bool(e.get("starttls")), username=e.get("user") or None,
                              password=e.get("password") or None, timeout=15)
        return "sent"
    except Exception as ex:
        log.warning("email failed: %s", ex)
        return f"failed: {ex}"


async def _post(url, payload):
    try:
        async with httpx.AsyncClient(timeout=15, verify=False) as c:
            r = await c.post(url, json=payload)
            return f"HTTP {r.status_code}"
    except Exception as ex:
        log.warning("post to %s failed: %s", url, ex)
        return f"failed: {ex}"


async def send_problem(p, opened):
    subject = f"[{'PROBLEM' if opened else 'RESOLVED'}] [{p.severity}] {p.title}"
    body = f"Object: {p.obj}\nSite: {p.site or '-'}\nStarted: {p.started:%Y-%m-%d %H:%M:%S} UTC"
    if not opened and p.ended:
        body += f"\nResolved: {p.ended:%Y-%m-%d %H:%M:%S} UTC"
    await send(subject, body)


def plan_text(plan, T):
    lines = [f"Incident: {plan['device']} is down ({T.site_name(plan['site'])})", ""]
    for n in plan.get("notes", []):
        lines.append(n)
    if plan["steps"]:
        lines += ["", "Cables to move:"]
        for i, s in enumerate(plan["steps"], 1):
            far = f" (far end moves to {s['far_new']})" if s.get("far_new") else ""
            lines.append(f"{i}. Cable {s.get('label') or '-'}"
                         f"{' KNC ' + str(s['knc']) if s.get('knc') else ''}: "
                         f"{s['from_dev']} {s['from_port']} -> {s['to_dev']} {s['to_port']} "
                         f"(to {s['peer']} {s.get('peer_port') or ''}){far}")
    if plan.get("no_spare"):
        lines += ["", "No backup port (stays down until the device is back):"]
        lines += [f"- {x['port']} to {x['peer']}" for x in plan["no_spare"]]
    if plan.get("isolated_now"):
        lines += ["", "Cut off now: " + ", ".join(plan["isolated_now"])]
    return "\n".join(lines)


async def send_incident(inc, T):
    await send(f"[INCIDENT] {inc.device} down: {len(inc.plan['steps'])} cables to move", plan_text(inc.plan, T))
