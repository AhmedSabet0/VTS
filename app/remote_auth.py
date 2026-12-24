"""Remote authentication policy (e.g. GitHub Secret Gist) for centralized password & kill-switch control."""

import asyncio
import hmac
import json
import logging
import re
import time

import httpx

from . import config, crypto

log = logging.getLogger("nettwin.remote_auth")

_GIST_RX = re.compile(r"^https?://gist\.github(?:usercontent)?\.com/(?:[^/]+/)?([0-9a-fA-F]{16,64})(?:/|$)")
_LOCK = asyncio.Lock()
_CACHE = {"policy": None, "ts": 0.0, "etag": None}


class RemoteAuthError(Exception):
    """Raised when remote authentication blocks access or is unreachable while required."""


def is_enabled() -> bool:
    return bool(config.REMOTE_AUTH_URL)


def _gist_id(url: str):
    m = _GIST_RX.match(url.strip())
    return m.group(1) if m else None


def _parse_policy(data) -> dict:
    if not isinstance(data, dict):
        raise ValueError("Remote auth payload must be a JSON object")
    return {
        "enabled": bool(data.get("enabled", True)),
        "session_version": str(data.get("session_version", "1")),
        "password_hash": str(data.get("password_hash") or "").strip(),
        "password": str(data.get("password") or ""),
        "message": str(data.get("message") or "").strip(),
    }


async def _fetch_from_network(url: str, etag: str | None):
    gid = _gist_id(url)
    headers = {"Accept": "application/vnd.github+json", "Cache-Control": "no-cache", "User-Agent": "nettwin"}
    if etag:
        headers["If-None-Match"] = etag

    async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as cli:
        if gid:
            api_url = f"https://api.github.com/gists/{gid}"
            r = await cli.get(api_url, headers=headers)
            if r.status_code == 304 and _CACHE["policy"] is not None:
                return _CACHE["policy"], etag
            if r.status_code == 200:
                files = r.json().get("files") or {}
                chosen = next((f for n, f in files.items() if n.endswith(".json")), None) or next(iter(files.values()), None)
                if not chosen or "content" not in chosen:
                    raise ValueError("Gist has no readable file content")
                return _parse_policy(json.loads(chosen["content"])), r.headers.get("ETag")
            # Fallback to raw gist URL if API rate-limited (403/429)
            raw_url = url if "gist.githubusercontent.com" in url else f"https://gist.githubusercontent.com/raw/{gid}"
            sep = "&" if "?" in raw_url else "?"
            r2 = await cli.get(f"{raw_url}{sep}cb={int(time.time())}", headers={"Cache-Control": "no-cache", "User-Agent": "nettwin"})
            r2.raise_for_status()
            return _parse_policy(r2.json()), None

        r = await cli.get(url, headers=headers)
        if r.status_code == 304 and _CACHE["policy"] is not None:
            return _CACHE["policy"], etag
        r.raise_for_status()
        return _parse_policy(r.json()), r.headers.get("ETag")


async def get_policy(force: bool = False):
    """Fetch remote auth policy with caching and required-online enforcement."""
    if not is_enabled():
        return None
    now_t = time.monotonic()
    ttl = 3.0 if force else max(5.0, float(config.REMOTE_AUTH_TTL))
    if _CACHE["policy"] is not None and (now_t - _CACHE["ts"]) < ttl:
        return _CACHE["policy"]

    async with _LOCK:
        now_t = time.monotonic()
        if _CACHE["policy"] is not None and (now_t - _CACHE["ts"]) < ttl:
            return _CACHE["policy"]
        try:
            pol, etag = await _fetch_from_network(config.REMOTE_AUTH_URL, _CACHE["etag"])
            _CACHE.update(policy=pol, ts=time.monotonic(), etag=etag)
            return pol
        except Exception as exc:
            log.warning("Remote auth fetch failed: %s", exc)
            if not config.REMOTE_AUTH_REQUIRED:
                return _CACHE["policy"]
            if not force and _CACHE["policy"] is not None and (now_t - _CACHE["ts"]) < max(config.REMOTE_AUTH_TTL * 3, 180):
                return _CACHE["policy"]
            raise RemoteAuthError("Internet connection required to verify access") from exc


def verify_password(password: str, policy: dict) -> bool:
    if policy.get("password_hash"):
        return crypto.check_password(password, policy["password_hash"])
    if policy.get("password"):
        return hmac.compare_digest(password, policy["password"])
    return False
