"""Encrypts SNMP communities and v3 keys at rest with a key derived from SECRET_KEY."""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from . import config


def _fernet():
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
    salt = hashlib.sha256(base64.b64encode(__import__("os").urandom(16))).hexdigest()[:32]
    h = hashlib.scrypt(pw.encode(), salt=salt.encode(), n=2**14, r=8, p=1).hex()
    return f"scrypt${salt}${h}"


def check_password(pw, stored):
    try:
        _, salt, h = stored.split("$")
    except (ValueError, AttributeError):
        return False
    test = hashlib.scrypt(pw.encode(), salt=salt.encode(), n=2**14, r=8, p=1).hex()
    return __import__("hmac").compare_digest(test, h)
