"""Password initialization, .env synchronization, and bulk password updates."""

import hashlib
import logging
import secrets

from sqlalchemy import select

from . import config, crypto
from .db import Session, Setting, User, engine, init_db

log = logging.getLogger("nettwin.passwords")
SYNC_KEY = "auth_sync"


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


async def _get_sync(s):
    row = await s.get(Setting, SYNC_KEY)
    if row and isinstance(row.value, dict):
        return row, dict(row.value)
    return row, {}


async def _save_sync(s, row, data: dict):
    if row:
        row.value = data
    else:
        s.add(Setting(key=SYNC_KEY, value=data))


async def sync_from_env():
    """Ensure initial admin exists and apply changed ADMIN_PASSWORD / ALL_USERS_PASSWORD from .env."""
    async with Session() as s:
        users = (await s.execute(select(User))).scalars().all()
        row, sync = await _get_sync(s)
        changed = False

        if not users:
            pw = config.ADMIN_PASSWORD or secrets.token_urlsafe(12)
            u = User(username=config.ADMIN_USER, pw_hash=crypto.hash_password(pw), role="admin")
            s.add(u)
            users = [u]
            if config.ADMIN_PASSWORD:
                sync["admin_env_hash"] = _digest(config.ADMIN_PASSWORD)
            else:
                log.warning("Created user %s with password %s (set ADMIN_PASSWORD in .env)", config.ADMIN_USER, pw)
            changed = True
        elif config.ADMIN_PASSWORD:
            h = _digest(config.ADMIN_PASSWORD)
            if sync.get("admin_env_hash") != h:
                u = next((x for x in users if x.username == config.ADMIN_USER), None)
                if u:
                    u.pw_hash = crypto.hash_password(config.ADMIN_PASSWORD)
                    u.failed = 0
                    u.locked_until = None
                else:
                    u = User(username=config.ADMIN_USER, pw_hash=crypto.hash_password(config.ADMIN_PASSWORD), role="admin")
                    s.add(u)
                    users.append(u)
                sync["admin_env_hash"] = h
                changed = True
                log.info("Updated password for %s from ADMIN_PASSWORD", config.ADMIN_USER)

        if config.ALL_USERS_PASSWORD:
            h_all = _digest(config.ALL_USERS_PASSWORD)
            if sync.get("all_env_hash") != h_all:
                pw_hash = crypto.hash_password(config.ALL_USERS_PASSWORD)
                for u in users:
                    u.pw_hash = pw_hash
                    u.failed = 0
                    u.locked_until = None
                sync["all_env_hash"] = h_all
                changed = True
                log.info("Updated password for all %d user(s) from ALL_USERS_PASSWORD", len(users))

        if changed:
            await _save_sync(s, row, sync)
            await s.commit()


async def set_user_password(username: str, password: str, role: str = "admin") -> User:
    async with Session() as s:
        u = (await s.execute(select(User).where(User.username == username))).scalar_one_or_none()
        if u:
            u.pw_hash = crypto.hash_password(password)
            u.failed = 0
            u.locked_until = None
        else:
            u = User(username=username, pw_hash=crypto.hash_password(password), role=role)
            s.add(u)
        if username == config.ADMIN_USER and config.ADMIN_PASSWORD:
            row, sync = await _get_sync(s)
            sync["admin_env_hash"] = _digest(config.ADMIN_PASSWORD)
            await _save_sync(s, row, sync)
        await s.commit()
        return u


async def set_all_passwords(password: str) -> int:
    async with Session() as s:
        users = (await s.execute(select(User))).scalars().all()
        if not users:
            u = User(username=config.ADMIN_USER, pw_hash=crypto.hash_password(password), role="admin")
            s.add(u)
            count = 1
        else:
            pw_hash = crypto.hash_password(password)
            for u in users:
                u.pw_hash = pw_hash
                u.failed = 0
                u.locked_until = None
            count = len(users)
        if config.ADMIN_PASSWORD or config.ALL_USERS_PASSWORD:
            row, sync = await _get_sync(s)
            if config.ADMIN_PASSWORD:
                sync["admin_env_hash"] = _digest(config.ADMIN_PASSWORD)
            if config.ALL_USERS_PASSWORD:
                sync["all_env_hash"] = _digest(config.ALL_USERS_PASSWORD)
            await _save_sync(s, row, sync)
        await s.commit()
        return count


async def cli_set_password(username: str, password: str):
    try:
        await init_db()
        await set_user_password(username, password)
    finally:
        await engine.dispose()


async def cli_set_all_passwords(password: str) -> int:
    try:
        await init_db()
        return await set_all_passwords(password)
    finally:
        await engine.dispose()
