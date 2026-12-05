"""Content IDs, canonical JSON, identities, signatures and sealing (spec sections 1-5)."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
from dataclasses import dataclass
from typing import Any, Optional

from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class MeshError(Exception):
    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code


def b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def from_b64url(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


_B32 = "abcdefghijklmnopqrstuvwxyz234567"


def base32(b: bytes) -> str:
    return base64.b32encode(b).decode().rstrip("=").lower()


def base32_decode(s: str) -> bytes:
    if any(c not in _B32 for c in s):
        raise MeshError("bad_base32")
    return base64.b32decode(s.upper() + "=" * (-len(s) % 8))


def sha256(b: bytes) -> bytes:
    return hashlib.sha256(b).digest()


CID_RE = re.compile(r"^pm1[a-z2-7]{52}$")


def cid_of(b: bytes) -> str:
    return "pm1" + base32(sha256(b))


def is_cid(v: Any) -> bool:
    return isinstance(v, str) and bool(CID_RE.match(v))


def _check(v: Any) -> None:
    if isinstance(v, float):
        if v != v or v in (float("inf"), float("-inf")):
            raise MeshError("bad_json", "non-finite number")
    elif isinstance(v, dict):
        for x in v.values():
            _check(x)
    elif isinstance(v, list):
        for x in v:
            _check(x)


def _utf16_key(k: str):
    return k.encode("utf-16-be")


def _sorted(v: Any) -> Any:
    if isinstance(v, dict):
        return {k: _sorted(v[k]) for k in sorted(v, key=_utf16_key)}
    if isinstance(v, list):
        return [_sorted(x) for x in v]
    return v


def canonical_json(v: Any) -> str:
    """Canonical JSON (spec 3): sorted keys, no whitespace, UTF-8 kept."""
    _check(v)
    return json.dumps(_sorted(v), separators=(",", ":"), ensure_ascii=False, sort_keys=False, allow_nan=False)


def canonical_bytes(v: Any) -> bytes:
    return canonical_json(v).encode("utf-8")


_PKCS8_PREFIX = bytes.fromhex("302e020100300506032b657004220420")


@dataclass
class Identity:
    """An ed25519 key pair; `public_key` is base64url of the raw 32 bytes."""

    private: Ed25519PrivateKey

    @staticmethod
    def generate() -> "Identity":
        return Identity(Ed25519PrivateKey.generate())

    @staticmethod
    def from_seed(seed: bytes) -> "Identity":
        return Identity(Ed25519PrivateKey.from_private_bytes(seed))

    @staticmethod
    def from_pkcs8(b64: str) -> "Identity":
        key = serialization.load_der_private_key(from_b64url(b64), password=None)
        assert isinstance(key, Ed25519PrivateKey)
        return Identity(key)

    @property
    def public_key(self) -> str:
        raw = self.private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        return b64url(raw)

    @property
    def private_key_pkcs8(self) -> str:
        return b64url(
            self.private.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        )

    def sign(self, data: bytes) -> str:
        return b64url(self.private.sign(data))


def node_id_of(public_key: str) -> str:
    return "pmn" + base32(sha256(from_b64url(public_key))[:16])


def verify_bytes(public_key: str, data: bytes, sig: str) -> bool:
    try:
        raw = from_b64url(public_key)
        if len(raw) != 32:
            return False
        Ed25519PublicKey.from_public_bytes(raw).verify(from_b64url(sig), data)
        return True
    except (InvalidSignature, ValueError):
        return False


def sign_object(identity: Identity, obj: dict) -> dict:
    body = {**obj, "signer": identity.public_key}
    body.pop("sig", None)
    return {**body, "sig": identity.sign(canonical_bytes(body))}


def verify_object(obj: Any) -> bool:
    if not isinstance(obj, dict) or not isinstance(obj.get("sig"), str) or not isinstance(obj.get("signer"), str):
        return False
    rest = {k: v for k, v in obj.items() if k != "sig"}
    return verify_bytes(obj["signer"], canonical_bytes(rest), obj["sig"])


def random_key() -> bytes:
    return os.urandom(32)


def seal(key: bytes, plaintext: bytes, aad: Optional[bytes] = None) -> bytes:
    if len(key) != 32:
        raise MeshError("bad_key", "key must be 32 bytes")
    iv = os.urandom(12)
    return iv + AESGCM(key).encrypt(iv, plaintext, aad)


def open_sealed(key: bytes, sealed: bytes, aad: Optional[bytes] = None) -> bytes:
    if len(key) != 32:
        raise MeshError("bad_key", "key must be 32 bytes")
    if len(sealed) < 28:
        raise MeshError("decrypt_failed", "too short")
    try:
        return AESGCM(key).decrypt(sealed[:12], sealed[12:], aad)
    except InvalidTag:
        raise MeshError("decrypt_failed", "wrong key or tampered data") from None
