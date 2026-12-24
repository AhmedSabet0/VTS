"""Encrypts SNMP communities and v3 keys at rest with a key derived from SECRET_KEY."""

import base64
import hashlib
import hmac
import os

from cryptography.fernet import Fernet, InvalidToken

from . import config


def _fernet():
    # "vtsmon:" is part of the key: changing it would make every stored SNMP secret unreadable
    key = hashlib.sha256(("vtsmon:" + config.SECRET_KEY).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def enc(text):
    if not text:
        return None
    return _fernet().encrypt(text.encode()).decode()


def dec(token):
    if not token:
        return None
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken:
        return None


def hash_password(pw):
    salt = hashlib.sha256(base64.b64encode(os.urandom(16))).hexdigest()[:32]
    h = hashlib.scrypt(pw.encode(), salt=salt.encode(), n=2**14, r=8, p=1).hex()
    return f"scrypt${salt}${h}"


def check_password(pw, stored):
    try:
        parts = str(stored or "").split("$")
        scheme = parts[0]
        if scheme == "scrypt" and len(parts) == 3:
            _, salt, h = parts
            test = hashlib.scrypt(pw.encode(), salt=salt.encode(), n=2**14, r=8, p=1).hex()
            return hmac.compare_digest(test, h)
        if scheme == "pbkdf2" and len(parts) == 4:
            _, iters, salt, h = parts
            test = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), int(iters)).hex()
            return hmac.compare_digest(test, h)
        if scheme == "sha256" and len(parts) == 3:
            _, salt, h = parts
            test = hashlib.sha256((salt + ":" + pw).encode()).hexdigest()
            return hmac.compare_digest(test, h)
        if str(stored or "").startswith("sha256:"):
            h = str(stored).split(":", 1)[1]
            test = hashlib.sha256(pw.encode()).hexdigest()
            return hmac.compare_digest(test, h)
    except (ValueError, TypeError):
        return False
    return False
