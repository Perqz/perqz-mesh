"""Single-writer encrypted logs (spec section 8)."""
from __future__ import annotations

import json
import time
from typing import Any, Dict, List, Optional

from .core import (Identity, MeshError, b64url, canonical_bytes, cid_of, from_b64url, open_sealed, random_key, seal,
                   sign_object, verify_object)


def log_id_of(genesis: dict) -> str:
    return cid_of(canonical_bytes(genesis))


def entry_id_of(entry: dict) -> str:
    return cid_of(canonical_bytes(entry))


def _aad(log_id: str, seq: int) -> bytes:
    return f"pm-log:{log_id}:{seq}".encode()


def create_log(writer: Identity, name: str) -> dict:
    genesis = {"v": 1, "type": "pm-log", "name": name, "writer": writer.public_key, "created": int(time.time() * 1000)}
    return {"genesis": genesis, "log_id": log_id_of(genesis), "key": random_key()}


def check_entry(genesis: dict, entry: Any, prev: Optional[dict]) -> Optional[str]:
    if not isinstance(entry, dict) or entry.get("v") != 1:
        return "bad_entry"
    if entry.get("log") != log_id_of(genesis):
        return "wrong_log"
    if entry.get("signer") != genesis["writer"]:
        return "not_writer"
    if not verify_object(entry):
        return "bad_signature"
    if entry.get("seq") != (prev["seq"] + 1 if prev else 1):
        return "bad_seq"
    if entry.get("prev") != (entry_id_of(prev) if prev else None):
        return "bad_prev"
    if not isinstance(entry.get("data"), str) or not isinstance(entry.get("ts"), int):
        return "bad_entry"
    return None


class LogWriter:
    def __init__(self, identity: Identity, genesis: dict, key: bytes, last: Optional[dict] = None) -> None:
        if genesis["writer"] != identity.public_key:
            raise MeshError("not_writer")
        self.identity, self.genesis, self.key, self.last = identity, genesis, key, last
        self.log_id = log_id_of(genesis)

    def append(self, ops: List[dict]) -> dict:
        seq = (self.last["seq"] if self.last else 0) + 1
        body = {
            "v": 1,
            "log": self.log_id,
            "seq": seq,
            "prev": entry_id_of(self.last) if self.last else None,
            "ts": int(time.time() * 1000),
            "data": b64url(seal(self.key, canonical_bytes(ops), _aad(self.log_id, seq))),
        }
        self.last = sign_object(self.identity, body)
        return self.last


def decrypt_entry(entry: dict, key: bytes) -> List[dict]:
    return json.loads(open_sealed(key, from_b64url(entry["data"]), _aad(entry["log"], entry["seq"])))


def materialize(genesis: dict, entries: List[dict], key: bytes) -> Dict[str, Dict[str, Any]]:
    tables: Dict[str, Dict[str, Any]] = {}
    prev = None
    for e in entries:
        err = check_entry(genesis, e, prev)
        if err:
            raise MeshError(err, f"seq {e.get('seq')}")
        for op in decrypt_entry(e, key):
            t = tables.setdefault(op["t"], {})
            if op["v"] is None:
                t.pop(op["k"], None)
            else:
                t[op["k"]] = op["v"]
        prev = e
    return tables


def valid_prefix(genesis: dict, entries: List[dict]) -> List[dict]:
    out: List[dict] = []
    for e in sorted(entries, key=lambda x: x.get("seq", 0)):
        if check_entry(genesis, e, out[-1] if out else None):
            break
        out.append(e)
    return out


def recover(genesis: dict, candidates: List[List[dict]]) -> List[dict]:
    chains = [valid_prefix(genesis, c) for c in candidates]
    best = max(chains, key=len, default=[])
    for c in chains:
        n = min(len(c), len(best))
        if n and entry_id_of(c[n - 1]) != entry_id_of(best[n - 1]):
            raise MeshError("fork", f"replicas disagree at seq {n}")
    return best
