"""Files, manifests and storage proofs (spec section 6)."""
from __future__ import annotations

import hmac
import json
import os
from typing import Dict, List, Optional, Protocol

from .core import MeshError, b64url, canonical_bytes, cid_of, from_b64url, is_cid, open_sealed, seal, sha256

DEFAULT_CHUNK_SIZE = 256 * 1024
MAX_CHUNK_SIZE = 1024 * 1024


class BlockSource(Protocol):
    def get(self, cid: str) -> Optional[bytes]: ...


class BlockSink(Protocol):
    def put(self, data: bytes) -> str: ...


class MemoryStore:
    def __init__(self) -> None:
        self.blocks: Dict[str, bytes] = {}

    def put(self, data: bytes) -> str:
        c = cid_of(data)
        self.blocks.setdefault(c, bytes(data))
        return c

    def get(self, cid: str) -> Optional[bytes]:
        return self.blocks.get(cid)


def add_file(sink: BlockSink, data: bytes, *, chunk_size: int = DEFAULT_CHUNK_SIZE, key: Optional[bytes] = None,
             name: Optional[str] = None, mime: Optional[str] = None) -> dict:
    if not 1 <= chunk_size <= MAX_CHUNK_SIZE:
        raise MeshError("bad_chunk_size")
    chunks: List[str] = []
    for at in range(0, len(data), chunk_size):
        part = data[at:at + chunk_size]
        chunks.append(sink.put(seal(key, part) if key else part))
    manifest: dict = {"v": 1, "type": "file", "size": len(data), "chunkSize": chunk_size, "chunks": chunks}
    if key:
        manifest["encrypted"] = True
    else:
        if name is not None:
            manifest["name"] = name
        if mime is not None:
            manifest["mime"] = mime
    root = sink.put(canonical_bytes(manifest))
    return {"root": root, "manifest": manifest, "blocks": [root, *chunks]}


def get_verified(source: BlockSource, cid: str) -> bytes:
    data = source.get(cid)
    if data is None:
        raise MeshError("not_found", cid)
    if cid_of(data) != cid:
        raise MeshError("bad_hash", cid)
    return data


def read_manifest(source: BlockSource, root: str) -> dict:
    m = json.loads(get_verified(source, root))
    if not (isinstance(m, dict) and m.get("v") == 1 and m.get("type") == "file" and isinstance(m.get("chunks"), list)
            and all(is_cid(c) for c in m["chunks"]) and isinstance(m.get("size"), int)):
        raise MeshError("bad_manifest")
    return m


def read_file(source: BlockSource, root: str, *, key: Optional[bytes] = None) -> bytes:
    m = read_manifest(source, root)
    if m.get("encrypted") and not key:
        raise MeshError("key_required", "this file is encrypted")
    parts = []
    for c in m["chunks"]:
        b = get_verified(source, c)
        parts.append(open_sealed(key, b) if m.get("encrypted") else b)
    out = b"".join(parts)
    if len(out) != m["size"]:
        raise MeshError("bad_size")
    return out


def new_challenge(cid: str) -> dict:
    return {"cid": cid, "nonce": b64url(os.urandom(16))}


def answer_challenge(block: bytes, nonce: str) -> str:
    return b64url(sha256(from_b64url(nonce) + block))


def check_answer(expected: str, answer: Optional[str]) -> bool:
    return isinstance(answer, str) and hmac.compare_digest(expected, answer)
