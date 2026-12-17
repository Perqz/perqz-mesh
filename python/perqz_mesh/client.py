"""Clients for mesh nodes: HTTP (spec 10) and framed TCP (spec 11.1)."""
from __future__ import annotations

import hashlib
import json
import socket
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from .core import Identity, MeshError, canonical_bytes, cid_of, verify_object
from .logs import log_id_of, recover
from .wire import METHODS, decode, decode_frame, encode, encode_frame, uvarint


def request_message(method: str, path: str, ts: str, body: bytes) -> bytes:
    return f"pm-req:1\n{method.upper()}\n{path}\n{ts}\n{hashlib.sha256(body).hexdigest()}".encode()


def sign_request(identity: Identity, method: str, path: str, body: bytes, now_ms: Optional[int] = None) -> Dict[str, str]:
    ts = str(now_ms if now_ms is not None else int(time.time() * 1000))
    return {"x-pm-key": identity.public_key, "x-pm-ts": ts, "x-pm-sig": identity.sign(request_message(method, path, ts, body))}


def matches_accelerator(cap: Dict[str, Any], req: Dict[str, Any]) -> bool:
    if cap.get("kind") != req.get("kind"):
        return False
    min_mem = req.get("minMemoryMb")
    if min_mem is not None and cap.get("memoryMb", 0) < min_mem:
        return False
    min_cnt = req.get("minCount")
    if min_cnt is not None and cap.get("count", 0) < min_cnt:
        return False
    vendor = req.get("vendor")
    if vendor and str(cap.get("vendor", "")).lower() != str(vendor).lower():
        return False
    model = req.get("model")
    if model and str(model).lower() not in str(cap.get("model", "")).lower():
        return False
    req_caps = req.get("capabilities") or {}
    offered = cap.get("capabilities") or {}
    for k, expected in req_caps.items():
        if k not in offered:
            return False
        actual = offered[k]
        if isinstance(expected, int) and not isinstance(expected, bool):
            if not isinstance(actual, int) or isinstance(actual, bool) or actual < expected:
                return False
        elif actual != expected:
            return False
    return True


class HttpClient:
    """Writes each block to `replication` nodes and reads from whichever returns the right bytes."""

    def __init__(self, peers: List[str], identity: Optional[Identity] = None, replication: int = 2, timeout: float = 30) -> None:
        self.peers = [p.rstrip("/") for p in peers]
        self.identity, self.replication, self.timeout = identity, replication, timeout

    def _req(self, peer: str, method: str, path: str, body: Optional[bytes] = None, signed: bool = False,
             content_type: str = "application/json"):
        headers = {"content-type": content_type} if body is not None else {}
        if signed:
            if not self.identity:
                raise MeshError("identity_required")
            headers.update(sign_request(self.identity, method, path, body or b""))
        req = urllib.request.Request(peer + path, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def _json(self, peer: str, method: str, path: str, value: Any = None, signed: bool = False) -> Any:
        body = None if value is None else json.dumps(value).encode()
        status, data = self._req(peer, method, path, body, signed)
        out = json.loads(data or b"{}")
        if status >= 400:
            raise MeshError(out.get("error", f"http_{status}"), f"{peer}: {out.get('message', '')}")
        return out

    def info(self, peer: str) -> dict:
        return self._json(peer, "GET", "/v1/info")

    def put(self, data: bytes) -> str:
        cid = cid_of(data)
        stored, errors = [], []
        for peer in self.peers:
            if len(stored) >= self.replication:
                break
            try:
                status, body = self._req(peer, "PUT", f"/v1/blocks?cid={cid}", data, True, "application/octet-stream")
                (stored if status == 200 else errors).append(peer if status == 200 else f"{peer}: {status}")
            except OSError as e:
                errors.append(f"{peer}: {e}")
        if not stored:
            raise MeshError("store_failed", "; ".join(errors) or "no peers")
        return cid

    def get(self, cid: str) -> Optional[bytes]:
        for peer in self.peers:
            try:
                status, data = self._req(peer, "GET", f"/v1/blocks/{cid}")
            except OSError:
                continue
            if status == 200 and cid_of(data) == cid:
                return data
        return None

    def challenge(self, peer: str, cid: str, nonce: str) -> Optional[str]:
        try:
            return self._json(peer, "POST", "/v1/challenge", {"cid": cid, "nonce": nonce})["answer"]
        except MeshError:
            return None

    def run_job(self, peer: str, spec: dict) -> dict:
        return self._json(peer, "POST", "/v1/jobs", {"spec": spec}, signed=True)["result"]

    def register_log(self, genesis: dict) -> List[str]:
        ok = []
        for peer in self.peers:
            try:
                self._json(peer, "POST", "/v1/logs", {"genesis": genesis}, signed=True)
                ok.append(peer)
            except (MeshError, OSError):
                pass
        if not ok:
            raise MeshError("store_failed", "no node accepted the log")
        return ok

    def push_entries(self, log_id: str, entries: List[dict]) -> int:
        n = 0
        for peer in self.peers:
            try:
                self._json(peer, "POST", f"/v1/logs/{log_id}/entries", {"entries": entries})
                n += 1
            except (MeshError, OSError):
                pass
        return n

    def fetch_log(self, genesis: dict) -> List[dict]:
        lid = log_id_of(genesis)
        copies = []
        for peer in self.peers:
            try:
                got: List[dict] = []
                while True:
                    batch = self._json(peer, "GET", f"/v1/logs/{lid}/entries?since={len(got)}")["entries"]
                    got += batch
                    if len(batch) < 1000:
                        break
                copies.append(got)
            except (MeshError, OSError):
                pass
        return recover(genesis, copies)

    def find_accelerators(self, requirement: Dict[str, Any], skip_busy: bool = False) -> List[Dict[str, Any]]:
        matches: List[Dict[str, Any]] = []
        for peer in self.peers:
            try:
                info = self.info(peer)
                if skip_busy and info.get("accelBusy"):
                    continue
                matched = [
                    cap
                    for cap in (info.get("accelerators") or [])
                    if verify_object(cap) and cap.get("signer") == info.get("publicKey") and matches_accelerator(cap, requirement)
                ]
                if matched:
                    matches.append({
                        "peer": peer,
                        "nodeId": info.get("nodeId"),
                        "publicKey": info.get("publicKey"),
                        "accelerators": matched,
                    })
            except (MeshError, OSError):
                pass
        return matches


class TcpClient:
    """Framed connection to one node (tcp://host:port): protobuf Frames with a varint length prefix."""

    def __init__(self, address: str, identity: Optional[Identity] = None, timeout: float = 30) -> None:
        u = urlparse(address)
        if u.scheme != "tcp":
            raise MeshError("bad_address", "expected tcp://host:port")
        self.sock = socket.create_connection((u.hostname, u.port), timeout=timeout)
        self.identity = identity
        self.next_id = 1
        self.lock = threading.Lock()
        self.buf = b""

    def _read_frame(self) -> bytes:
        while True:
            length, shift, i = 0, 0, 0
            while i < len(self.buf):
                b = self.buf[i]
                length |= (b & 0x7F) << shift
                i += 1
                if not b & 0x80:
                    if len(self.buf) >= i + length:
                        frame, self.buf = self.buf[i:i + length], self.buf[i + length:]
                        return frame
                    break
                shift += 7
            chunk = self.sock.recv(65536)
            if not chunk:
                raise MeshError("closed", "connection closed")
            self.buf += chunk

    def call(self, method: str, request: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        req_schema, res_schema, write = METHODS[method]
        payload = encode(req_schema, request or {})
        with self.lock:
            fid = self.next_id
            self.next_id += 1
            frame: Dict[str, Any] = {"id": fid, "method": method, "payload": payload, "response": False}
            if write:
                if not self.identity:
                    raise MeshError("identity_required")
                h = sign_request(self.identity, "RPC", f"/v1/rpc/{method}", payload)
                frame["auth"] = {"key": h["x-pm-key"], "ts": int(h["x-pm-ts"]), "sig": h["x-pm-sig"]}
            data = encode_frame(frame)
            self.sock.sendall(uvarint(len(data)) + data)
            while True:
                reply = decode_frame(self._read_frame())
                if reply["response"] and reply["id"] == fid:
                    break
        if reply["error"]:
            raise MeshError(reply["error"]["code"], reply["error"]["message"])
        return decode(res_schema, reply["payload"])

    def put(self, data: bytes) -> str:
        return self.call("PutBlock", {"data": data})["cid"]

    def get(self, cid: str) -> Optional[bytes]:
        try:
            return self.call("GetBlock", {"cid": cid})["data"]
        except MeshError as e:
            if e.code == "not_found":
                return None
            raise

    def close(self) -> None:
        self.sock.close()
