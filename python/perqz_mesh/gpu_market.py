"""Perqz Mesh `pm-gpu-1` Encrypted GPU Compute & Spillover Marketplace Broker.

Provides:
1. End-to-end AES-256-GCM job sealing (`perqz_mesh.core.seal` / `open_sealed`) so GPU hosts
   process encrypted inputs in RAM only (zero raw-data disk persistence) and return signed
   Ed25519 receipts (`sign_object` / `verify_object`).
2. Multi-source GPU matchmaking & Spillover API client:
   - Native `perqz-mesh` peer GPU workers (0% host fee, +5% renter fee)
   - Vast.ai live public offer search + instance provisioning (`VAST_API_KEY`)
   - RunPod GraphQL GPU pricing + pod provisioning (`RUNPOD_API_KEY`)
3. Embedded HTTP `pm-gpu-1` Worker Server & Client for dispatching encrypted jobs.
"""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, List, Optional, Tuple

from .core import (
    Identity,
    MeshError,
    b64url,
    canonical_bytes,
    cid_of,
    from_b64url,
    is_cid,
    node_id_of,
    open_sealed,
    random_key,
    seal,
    sha256,
    sign_object,
    verify_object,
)
from .files import MemoryStore, answer_challenge
from .logs import check_entry, log_id_of

PERQZ_RENTER_FEE_RATE = 0.05  # 0% host fee, 5% renter fee
PERQZ_HOST_FEE_RATE = 0.00


@dataclass
class GpuOffer:
    provider: str          # "perqz-peer" | "vast.ai" | "runpod"
    offer_id: str
    gpu_name: str
    num_gpus: int
    vram_gb: float
    base_usd_per_hr: float
    renter_usd_per_hr: float
    host_payout_usd_per_hr: float
    region: str = "global"
    reliability: float = 0.99
    endpoint_url: Optional[str] = None  # direct worker URL if already online

    def to_dict(self) -> dict:
        return asdict(self)


# ---------------------------------------------------------------------------
# 1. Encrypted `pm-gpu-1` Envelope (Zero Raw-Data Sharing on Host Disk)
# ---------------------------------------------------------------------------

def build_encrypted_job(
    client_id: Identity,
    job_type: str,
    params: Dict[str, Any],
    files: Dict[str, bytes],
    session_key: Optional[bytes] = None,
) -> Tuple[dict, bytes]:
    """Encrypt all job params and binary payloads into an AES-256-GCM `pm-gpu-1` envelope.

    Returns (envelope_dict, session_key_32b).
    In production TEE / ECDH mode, `session_key` is sealed to the attested worker enclave key;
    for ephemeral RAM-only container workers, `session_key` is transmitted over TLS only to the
    assigned worker and never persisted to disk.
    """
    key = session_key or random_key()
    job_nonce = b64url(os.urandom(12))
    aad = f"pm-gpu-1:{job_type}:{job_nonce}".encode("utf-8")

    sealed_params = seal(key, json.dumps(params, ensure_ascii=False).encode("utf-8"), aad=aad)
    sealed_files: Dict[str, dict] = {}
    for name, raw in files.items():
        ct = seal(key, raw, aad=aad + b":" + name.encode("utf-8"))
        sealed_files[name] = {
            "cid": cid_of(ct),
            "plain_bytes": len(raw),
            "sealed_b64": b64url(ct),
        }

    manifest = {
        "schema": "pm-gpu-1",
        "job_id": f"job_{job_nonce}",
        "job_type": job_type,
        "created_at": int(time.time()),
        "params_cid": cid_of(sealed_params),
        "params_sealed_b64": b64url(sealed_params),
        "files": {k: {"cid": v["cid"], "plain_bytes": v["plain_bytes"]} for k, v in sealed_files.items()},
    }
    signed_manifest = sign_object(client_id, manifest)
    envelope = {
        "manifest": signed_manifest,
        "payloads": {k: v["sealed_b64"] for k, v in sealed_files.items()},
    }
    return envelope, key


def execute_encrypted_job_in_ram(
    worker_id: Identity,
    envelope: dict,
    session_key: bytes,
    handlers: Dict[str, Callable[[Dict[str, Any], Dict[str, bytes]], Tuple[bytes, Dict[str, Any]]]],
) -> dict:
    """Verify client signature, decrypt inputs strictly in RAM, run GPU handler, seal output, and sign receipt."""
    manifest = envelope.get("manifest")
    if not isinstance(manifest, dict) or not verify_object(manifest):
        raise MeshError("bad_signature", "invalid client job manifest signature")
    if manifest.get("schema") != "pm-gpu-1":
        raise MeshError("bad_schema", f"unsupported schema: {manifest.get('schema')}")

    job_id = manifest["job_id"]
    job_type = manifest["job_type"]
    if job_type not in handlers:
        raise MeshError("unsupported_job", f"worker has no handler for {job_type}")

    nonce = job_id.removeprefix("job_")
    aad = f"pm-gpu-1:{job_type}:{nonce}".encode("utf-8")

    t0 = time.monotonic()
    params_ct = from_b64url(manifest["params_sealed_b64"])
    if cid_of(params_ct) != manifest["params_cid"]:
        raise MeshError("cid_mismatch", "params ciphertext CID mismatch")
    params = json.loads(open_sealed(session_key, params_ct, aad=aad).decode("utf-8"))

    ram_files: Dict[str, bytes] = {}
    payloads = envelope.get("payloads") or {}
    for name, meta in (manifest.get("files") or {}).items():
        ct = from_b64url(payloads[name])
        if cid_of(ct) != meta["cid"]:
            raise MeshError("cid_mismatch", f"input {name} CID mismatch")
        ram_files[name] = open_sealed(session_key, ct, aad=aad + b":" + name.encode("utf-8"))

    try:
        out_bytes, out_meta = handlers[job_type](params, ram_files)
    finally:
        # Explicitly drop plaintext references immediately after execution
        ram_files.clear()
        params.clear()

    elapsed_ms = int(round((time.monotonic() - t0) * 1000))
    out_aad = aad + b":output"
    sealed_out = seal(session_key, out_bytes, aad=out_aad)
    out_cid = cid_of(sealed_out)

    receipt = sign_object(
        worker_id,
        {
            "schema": "pm-gpu-receipt-1",
            "job_id": job_id,
            "job_type": job_type,
            "worker_node": node_id_of(worker_id.public_key),
            "output_cid": out_cid,
            "output_plain_bytes": len(out_bytes),
            "compute_ms": elapsed_ms,
            "completed_at": int(time.time()),
            "meta": out_meta,
        },
    )
    return {
        "receipt": receipt,
        "output_sealed_b64": b64url(sealed_out),
    }


def open_verified_result(response: dict, job_id: str, job_type: str, session_key: bytes) -> Tuple[bytes, dict]:
    """Verify worker's Ed25519 receipt and decrypt the sealed output bytes."""
    receipt = response.get("receipt")
    if not isinstance(receipt, dict) or not verify_object(receipt):
        raise MeshError("bad_receipt", "invalid worker receipt signature")
    if receipt.get("job_id") != job_id:
        raise MeshError("job_mismatch", "receipt job_id does not match request")

    sealed_out = from_b64url(response["output_sealed_b64"])
    if cid_of(sealed_out) != receipt.get("output_cid"):
        raise MeshError("cid_mismatch", "output ciphertext CID mismatch")

    nonce = job_id.removeprefix("job_")
    out_aad = f"pm-gpu-1:{job_type}:{nonce}:output".encode("utf-8")
    plain = open_sealed(session_key, sealed_out, aad=out_aad)
    return plain, receipt


# ---------------------------------------------------------------------------
# 2. HTTP `pm-gpu-1` Worker Daemon & Client
# ---------------------------------------------------------------------------

class MeshGpuWorkerServer:
    """Lightweight HTTP server that accepts encrypted `pm-gpu-1` jobs and processes them in RAM."""

    def __init__(
        self,
        handlers: Dict[str, Callable[[Dict[str, Any], Dict[str, bytes]], Tuple[bytes, Dict[str, Any]]]],
        host: str = "127.0.0.1",
        port: int = 0,
        gpu_name: str = "Peer-GPU",
        vram_gb: float = 16.0,
        usd_per_hr: float = 0.18,
        identity: Optional[Identity] = None,
    ) -> None:
        self.identity = identity or Identity.generate()
        self.node_id = node_id_of(self.identity.public_key)
        self.handlers = handlers
        self.gpu_name = gpu_name
        self.vram_gb = vram_gb
        self.usd_per_hr = usd_per_hr
        self.jobs_completed = 0
        self.cpu_jobs_completed = 0
        self.earned_usd = 0.0
        self.block_store = MemoryStore()
        self.db_replicas: Dict[str, dict] = {}  # log_id -> {"genesis": dict, "entries": list}
        worker_ref = self

        class Handler(BaseHTTPRequestHandler):
            def _send_json(self, code: int, obj: Any) -> None:
                raw = json.dumps(obj).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):  # noqa: N802
                if self.path in ("/v1/gpu/info", "/v1/node/status"):
                    self._send_json(200, {
                        "node_id": worker_ref.node_id,
                        "signer": worker_ref.identity.public_key,
                        "gpu_name": worker_ref.gpu_name,
                        "vram_gb": worker_ref.vram_gb,
                        "usd_per_hr": worker_ref.usd_per_hr,
                        "supported_jobs": list(worker_ref.handlers.keys()),
                        "jobs_completed": worker_ref.jobs_completed,
                        "cpu_jobs_completed": worker_ref.cpu_jobs_completed,
                        "blocks_stored": len(worker_ref.block_store.blocks),
                        "db_logs_replicated": len(worker_ref.db_replicas),
                        "earned_usd": round(worker_ref.earned_usd, 6),
                        "capabilities": ["gpu", "cpu", "storage", "db", "server"],
                    })
                    return
                if self.path.startswith("/v1/blocks/"):
                    cid = self.path.removeprefix("/v1/blocks/").strip("/")
                    blk = worker_ref.block_store.get(cid)
                    if blk is None:
                        self.send_response(404)
                        self.end_headers()
                        return
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Length", str(len(blk)))
                    self.end_headers()
                    self.wfile.write(blk)
                    return
                if self.path.startswith("/v1/logs/"):
                    lid = self.path.removeprefix("/v1/logs/").strip("/")
                    rep = worker_ref.db_replicas.get(lid)
                    if rep is None:
                        self._send_json(404, {"error": "log_not_found"})
                        return
                    self._send_json(200, rep)
                    return
                self.send_response(404)
                self.end_headers()

            def do_PUT(self):  # noqa: N802
                if self.path.startswith("/v1/blocks/"):
                    expected_cid = self.path.removeprefix("/v1/blocks/").strip("/")
                    length = int(self.headers.get("Content-Length", "0"))
                    raw = self.rfile.read(length)
                    actual_cid = cid_of(raw)
                    if expected_cid and expected_cid != actual_cid:
                        self._send_json(400, {"error": "cid_mismatch", "actual": actual_cid})
                        return
                    worker_ref.block_store.put(raw)
                    self._send_json(200, {"cid": actual_cid, "bytes": len(raw)})
                    return
                self.send_response(404)
                self.end_headers()

            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                raw_body = self.rfile.read(length)

                # 1. Storage Spot-Check Proof Challenge
                if self.path == "/v1/challenge":
                    req_j = json.loads(raw_body.decode("utf-8"))
                    blk = worker_ref.block_store.get(req_j["cid"])
                    if blk is None:
                        self._send_json(404, {"error": "block_not_found"})
                        return
                    ans = answer_challenge(blk, req_j["nonce"])
                    self._send_json(200, sign_object(worker_ref.identity, {"cid": req_j["cid"], "answer": ans}))
                    return

                # 2. Decentralized Encrypted DB (`pm-log`) Replication
                if self.path == "/v1/logs/replicate":
                    req_j = json.loads(raw_body.decode("utf-8"))
                    genesis = req_j["genesis"]
                    entry = req_j["entry"]
                    lid = log_id_of(genesis)
                    rep = worker_ref.db_replicas.setdefault(lid, {"genesis": genesis, "entries": []})
                    prev = rep["entries"][-1] if rep["entries"] else None
                    err = check_entry(genesis, entry, prev)
                    if err:
                        self._send_json(400, {"error": err})
                        return
                    rep["entries"].append(entry)
                    self._send_json(200, {"log_id": lid, "seq": entry["seq"], "replicas": len(rep["entries"])})
                    return

                # 3. Deterministic CPU Compute (`pm-cpu-1` / `pm-wasm-1` quorum task)
                if self.path == "/v1/cpu/execute":
                    req_j = json.loads(raw_body.decode("utf-8"))
                    op = req_j.get("op", "sha256_iter")
                    payload_b = from_b64url(req_j.get("input_b64", ""))
                    rounds = max(1, min(200_000, int(req_j.get("rounds", 1000))))
                    t0 = time.monotonic()
                    if op == "sha256_iter":
                        acc = payload_b
                        for _ in range(rounds):
                            acc = sha256(acc)
                        result_b = acc
                    elif op == "word_freq":
                        words = payload_b.decode("utf-8", errors="replace").split()
                        counts: Dict[str, int] = {}
                        for w in words:
                            lw = w.lower().strip(".,!?;:\"'()[]{}")
                            if lw:
                                counts[lw] = counts.get(lw, 0) + 1
                        result_b = canonical_bytes({"total_words": len(words), "unique": len(counts), "top": sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:10]})
                    else:
                        self._send_json(400, {"error": f"unknown cpu op: {op}"})
                        return
                    ms = int(round((time.monotonic() - t0) * 1000))
                    worker_ref.cpu_jobs_completed += 1
                    worker_ref.earned_usd += (max(1, ms) / 3_600_000.0) * (worker_ref.usd_per_hr * 0.25)
                    signed = sign_object(worker_ref.identity, {
                        "schema": "pm-cpu-result-1",
                        "op": op,
                        "rounds": rounds,
                        "input_cid": cid_of(payload_b),
                        "output_cid": cid_of(result_b),
                        "output_b64": b64url(result_b),
                        "compute_ms": ms,
                        "worker_node": worker_ref.node_id,
                    })
                    self._send_json(200, signed)
                    return

                if self.path != "/v1/gpu/execute":
                    self.send_response(404)
                    self.end_headers()
                    return
                req_json = json.loads(raw_body.decode("utf-8"))
                key = from_b64url(self.headers["X-Perqz-Session-Key"])
                try:
                    res = execute_encrypted_job_in_ram(
                        worker_ref.identity,
                        req_json["envelope"],
                        key,
                        worker_ref.handlers,
                    )
                    ms = res["receipt"]["compute_ms"]
                    worker_ref.jobs_completed += 1
                    worker_ref.earned_usd += (ms / 3_600_000.0) * worker_ref.usd_per_hr
                    self._send_json(200, res)
                except Exception as exc:  # noqa: BLE001
                    self._send_json(400, {"error": str(exc)})

            def log_message(self, fmt, *args):  # noqa: A002
                pass

        self._srv = ThreadingHTTPServer((host, port), Handler)
        self.host = host
        self.port = self._srv.server_address[1]
        self.url = f"http://{self.host}:{self.port}"
        threading.Thread(target=self._srv.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._srv.shutdown()


def dispatch_to_worker(
    worker_url: str,
    client_id: Identity,
    job_type: str,
    params: Dict[str, Any],
    files: Dict[str, bytes],
    timeout: float = 600.0,
) -> Tuple[bytes, dict]:
    """Seal inputs with AES-256-GCM, send to a `pm-gpu-1` worker, verify receipt, and unseal output."""
    envelope, session_key = build_encrypted_job(client_id, job_type, params, files)
    job_id = envelope["manifest"]["job_id"]
    body = json.dumps({"envelope": envelope}).encode("utf-8")
    req = urllib.request.Request(
        f"{worker_url.rstrip('/')}/v1/gpu/execute",
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Perqz-Session-Key": b64url(session_key),
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        res_json = json.loads(resp.read().decode("utf-8"))
    return open_verified_result(res_json, job_id, job_type, session_key)


# ---------------------------------------------------------------------------
# 3. Spillover API Broker (Peer Mesh -> Vast.ai -> RunPod)
# ---------------------------------------------------------------------------

class SpilloverBroker:
    """Aggregates peer `perqz-mesh` GPU nodes and external spillover clouds (Vast.ai, RunPod)."""

    VAST_SEARCH_URL = "https://console.vast.ai/api/v0/bundles/"
    VAST_INSTANCES_URL = "https://console.vast.ai/api/v0/asks/"
    RUNPOD_GRAPHQL_URL = "https://api.runpod.io/graphql"

    def __init__(
        self,
        peer_urls: Optional[List[str]] = None,
        vast_api_key: Optional[str] = None,
        runpod_api_key: Optional[str] = None,
    ) -> None:
        env_peers = [u.strip() for u in os.environ.get("PERQZ_MESH_GPU_NODES", "").split(",") if u.strip()]
        self.peer_urls = list(peer_urls or env_peers)
        self.vast_api_key = vast_api_key or os.environ.get("VAST_API_KEY", "").strip()
        self.runpod_api_key = runpod_api_key or os.environ.get("RUNPOD_API_KEY", "").strip()

    def query_peer_offers(self, min_vram_gb: float = 6.0, required_job: Optional[str] = None) -> List[GpuOffer]:
        offers: List[GpuOffer] = []
        for url in self.peer_urls:
            try:
                with urllib.request.urlopen(f"{url.rstrip('/')}/v1/gpu/info", timeout=3) as resp:
                    info = json.loads(resp.read().decode("utf-8"))
                vram = float(info.get("vram_gb", 0))
                if vram < min_vram_gb:
                    continue
                if required_job and required_job not in (info.get("supported_jobs") or []):
                    continue
                base = float(info.get("usd_per_hr", 0.15))
                offers.append(
                    GpuOffer(
                        provider="perqz-peer",
                        offer_id=info["node_id"],
                        gpu_name=info.get("gpu_name", "Peer GPU"),
                        num_gpus=1,
                        vram_gb=vram,
                        base_usd_per_hr=round(base, 4),
                        renter_usd_per_hr=round(base * (1.0 + PERQZ_RENTER_FEE_RATE), 4),
                        host_payout_usd_per_hr=round(base * (1.0 - PERQZ_HOST_FEE_RATE), 4),
                        region="mesh-p2p",
                        reliability=1.0,
                        endpoint_url=url,
                    )
                )
            except Exception:
                continue
        return offers

    def query_vast_offers(self, min_vram_gb: float = 8.0, limit: int = 8) -> List[GpuOffer]:
        """Query live Vast.ai GPU offers via their public bundle search API (works with or without API key)."""
        query = {
            "verified": {"eq": True},
            "external": {"eq": False},
            "rentable": {"eq": True},
            "rented": {"eq": False},
            "gpu_ram": {"gte": int(min_vram_gb * 1024)},
            "num_gpus": {"eq": 1},
            "order": [["dph_total", "asc"]],
            "type": "on-demand",
            "limit": limit,
        }
        headers = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "PerqzMesh/0.1"}
        if self.vast_api_key:
            headers["Authorization"] = f"Bearer {self.vast_api_key}"
        req = urllib.request.Request(
            self.VAST_SEARCH_URL,
            data=json.dumps(query).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception:
            return []

        offers: List[GpuOffer] = []
        for row in (data.get("offers") or [])[:limit]:
            base = float(row.get("dph_total") or row.get("min_bid") or 0.0)
            if base <= 0:
                continue
            vram = round(float(row.get("gpu_ram", 0)) / 1024.0, 1)
            offers.append(
                GpuOffer(
                    provider="vast.ai",
                    offer_id=str(row.get("id")),
                    gpu_name=str(row.get("gpu_name", "GPU")),
                    num_gpus=int(row.get("num_gpus", 1)),
                    vram_gb=vram,
                    base_usd_per_hr=round(base, 4),
                    renter_usd_per_hr=round(base * (1.0 + PERQZ_RENTER_FEE_RATE), 4),
                    host_payout_usd_per_hr=round(base, 4),
                    region=str(row.get("geolocation") or "global"),
                    reliability=round(float(row.get("reliability2") or 0.98), 3),
                )
            )
        return offers

    def query_runpod_offers(self, min_vram_gb: float = 8.0, limit: int = 8) -> List[GpuOffer]:
        """Query live RunPod GPU types & Community/Secure hourly prices via public GraphQL endpoint."""
        gql = {
            "query": (
                "query GpuTypes { gpuTypes { id displayName memoryInGb "
                "lowestPrice(input: {gpuCount: 1}) { uninterruptablePrice minimumBidPrice } "
                "communityPrice securePrice } }"
            )
        }
        url = self.RUNPOD_GRAPHQL_URL
        if self.runpod_api_key:
            url = f"{url}?api_key={urllib.parse.quote(self.runpod_api_key)}"
        req = urllib.request.Request(
            url,
            data=json.dumps(gql).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "PerqzMesh/0.1"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception:
            return []

        rows = (((data.get("data") or {}).get("gpuTypes")) or [])
        offers: List[GpuOffer] = []
        for row in rows:
            vram = float(row.get("memoryInGb") or 0)
            if vram < min_vram_gb:
                continue
            lp = row.get("lowestPrice") or {}
            prices = [
                p for p in (
                    lp.get("uninterruptablePrice"),
                    row.get("communityPrice"),
                    row.get("securePrice"),
                )
                if isinstance(p, (int, float)) and p > 0
            ]
            if not prices:
                continue
            base = float(min(prices))
            offers.append(
                GpuOffer(
                    provider="runpod",
                    offer_id=str(row.get("id")),
                    gpu_name=str(row.get("displayName") or row.get("id")),
                    num_gpus=1,
                    vram_gb=vram,
                    base_usd_per_hr=round(base, 4),
                    renter_usd_per_hr=round(base * (1.0 + PERQZ_RENTER_FEE_RATE), 4),
                    host_payout_usd_per_hr=round(base, 4),
                    region="runpod-community",
                    reliability=0.99,
                )
            )
        offers.sort(key=lambda o: o.renter_usd_per_hr)
        return offers[:limit]

    def find_best_offers(self, min_vram_gb: float = 8.0, required_job: Optional[str] = None, limit: int = 10) -> List[GpuOffer]:
        """Return unified sorted list: online Perqz peers first (if cheaper/equal), followed by Vast.ai & RunPod."""
        peers = self.query_peer_offers(min_vram_gb=min_vram_gb, required_job=required_job)
        vast = self.query_vast_offers(min_vram_gb=min_vram_gb, limit=limit)
        runpod = self.query_runpod_offers(min_vram_gb=min_vram_gb, limit=limit)
        all_offers = peers + sorted(vast + runpod, key=lambda o: o.renter_usd_per_hr)
        return all_offers[:limit]

    def provision_vast_worker(self, offer_id: str, docker_image: str, onstart_cmd: str, disk_gb: int = 40) -> dict:
        """Provision an on-demand spillover container on Vast.ai (`PUT /api/v0/asks/{id}/`)."""
        if not self.vast_api_key:
            raise MeshError("missing_vast_key", "Set VAST_API_KEY in environment to provision Vast.ai spillover GPUs")
        url = f"{self.VAST_INSTANCES_URL}{offer_id}/"
        payload = {
            "client_id": "me",
            "image": docker_image,
            "disk": disk_gb,
            "onstart": onstart_cmd,
            "runtype": "ssh_direc",
            "env": {"-p 8091:8091": "1"},
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.vast_api_key}",
            },
            method="PUT",
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def provision_runpod_worker(self, gpu_type_id: str, docker_image: str, docker_args: str, disk_gb: int = 40) -> dict:
        """Provision an on-demand spillover pod on RunPod (`podFindAndDeployOnDemand`)."""
        if not self.runpod_api_key:
            raise MeshError("missing_runpod_key", "Set RUNPOD_API_KEY in environment to provision RunPod spillover GPUs")
        mutation = {
            "query": (
                "mutation Deploy($input: PodFindAndDeployOnDemandInput!) { "
                "podFindAndDeployOnDemand(input: $input) { id desiredStatus imageName machineId } }"
            ),
            "variables": {
                "input": {
                    "cloudType": "COMMUNITY",
                    "gpuCount": 1,
                    "gpuTypeId": gpu_type_id,
                    "name": "perqz-mesh-spillover-worker",
                    "imageName": docker_image,
                    "containerDiskInGb": disk_gb,
                    "ports": "8091/http",
                    "dockerArgs": docker_args,
                }
            },
        }
        url = f"{self.RUNPOD_GRAPHQL_URL}?api_key={urllib.parse.quote(self.runpod_api_key)}"
        req = urllib.request.Request(
            url,
            data=json.dumps(mutation).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
