"""Protobuf codec for mesh.proto (no generated code) and Frame encoding (spec section 11)."""
from __future__ import annotations

from typing import Any, Dict, List, Tuple

from .core import MeshError

# (field number, name, type, repeated)  type: string | bytes | uint64 | int64 | uint32 | bool | message:<Name>
Schema = List[Tuple[int, str, str, bool]]

SCHEMAS: Dict[str, Schema] = {
    "Auth": [(1, "key", "string", False), (2, "ts", "int64", False), (3, "sig", "string", False)],
    "Error": [(1, "code", "string", False), (2, "message", "string", False)],
    "Frame": [(1, "id", "uint64", False), (2, "method", "string", False), (3, "payload", "bytes", False),
              (4, "auth", "message:Auth", False), (5, "error", "message:Error", False), (6, "response", "bool", False)],
}

METHODS: Dict[str, Tuple[Schema, Schema, bool]] = {
    "Info": ([], [(1, "protocol", "uint32", False), (2, "version", "string", False), (3, "nodeId", "string", False),
                  (4, "publicKey", "string", False), (5, "storage", "bool", False), (6, "logs", "bool", False),
                  (7, "compute", "bool", False), (8, "open", "bool", False)], False),
    "Peers": ([], [(1, "peers", "string", True)], False),
    "GetBlock": ([(1, "cid", "string", False)], [(1, "data", "bytes", False)], False),
    "PutBlock": ([(1, "data", "bytes", False), (2, "expectedCid", "string", False)], [(1, "cid", "string", False)], True),
    "Challenge": ([(1, "cid", "string", False), (2, "nonce", "string", False)], [(1, "answer", "string", False)], False),
    "RunJob": ([(1, "specJson", "bytes", False)], [(1, "resultJson", "bytes", False)], True),
    "RegisterLog": ([(1, "genesisJson", "bytes", False)], [(1, "log", "string", False)], True),
    "GetLog": ([(1, "log", "string", False)],
               [(1, "genesisJson", "bytes", False), (2, "length", "uint64", False), (3, "headJson", "bytes", False)], False),
    "GetEntries": ([(1, "log", "string", False), (2, "since", "uint64", False)], [(1, "entriesJson", "bytes", True)], False),
    "AppendEntries": ([(1, "log", "string", False), (2, "entriesJson", "bytes", True)],
                      [(1, "added", "uint64", False), (2, "length", "uint64", False)], False),
}


def uvarint(n: int) -> bytes:
    n &= (1 << 64) - 1
    out = bytearray()
    while n > 0x7F:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    out.append(n)
    return bytes(out)


def _schema(t: str) -> Schema:
    return SCHEMAS[t.split(":", 1)[1]]


def encode(schema: Schema, msg: Dict[str, Any]) -> bytes:
    out = bytearray()
    for no, name, typ, repeated in schema:
        v = msg.get(name)
        values = (v or []) if repeated else [v]
        for x in values:
            if x is None:
                continue
            if not repeated and typ != "bool" and not typ.startswith("message") and (x == "" or x == b"" or x == 0):
                continue
            if typ == "bool":
                if not x and not repeated:
                    continue
                out += uvarint(no << 3) + uvarint(1 if x else 0)
            elif typ in ("string", "bytes") or typ.startswith("message"):
                b = x.encode() if typ == "string" else encode(_schema(typ), x) if typ.startswith("message") else bytes(x)
                out += uvarint((no << 3) | 2) + uvarint(len(b)) + b
            else:
                if typ != "int64" and x < 0:
                    raise MeshError("bad_message", f"{name} must not be negative")
                out += uvarint(no << 3) + uvarint(int(x))
    return bytes(out)


def decode(schema: Schema, buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for _, name, typ, repeated in schema:
        out[name] = [] if repeated else "" if typ == "string" else b"" if typ == "bytes" else False if typ == "bool" else None if typ.startswith("message") else 0
    by_no = {f[0]: f for f in schema}
    i = 0

    def varint() -> int:
        nonlocal i
        result = shift = 0
        while True:
            if i >= len(buf):
                raise MeshError("bad_message", "truncated varint")
            b = buf[i]
            i += 1
            result |= (b & 0x7F) << shift
            if not b & 0x80:
                return result
            shift += 7
            if shift > 63:
                raise MeshError("bad_message", "varint too long")

    while i < len(buf):
        key = varint()
        no, wire = key >> 3, key & 7
        f = by_no.get(no)
        if wire == 0:
            n = varint()
            if not f:
                continue
            _, name, typ, repeated = f
            v: Any = bool(n) if typ == "bool" else (n - (1 << 64) if typ == "int64" and n >= 1 << 63 else n)
        elif wire == 2:
            ln = varint()
            if i + ln > len(buf):
                raise MeshError("bad_message", "truncated field")
            b = buf[i:i + ln]
            i += ln
            if not f:
                continue
            _, name, typ, repeated = f
            v = b.decode() if typ == "string" else decode(_schema(typ), b) if typ.startswith("message") else bytes(b)
        elif wire == 1:
            i += 8
            continue
        elif wire == 5:
            i += 4
            continue
        else:
            raise MeshError("bad_message", f"wire type {wire}")
        if repeated:
            out[name].append(v)
        else:
            out[name] = v
    return out


def encode_frame(frame: Dict[str, Any]) -> bytes:
    return encode(SCHEMAS["Frame"], frame)


def decode_frame(b: bytes) -> Dict[str, Any]:
    return decode(SCHEMAS["Frame"], b)
