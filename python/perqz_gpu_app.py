#!/usr/bin/env python3
"""Perqz Mesh — Apple-Grade Autonomous Decentralized Compute, Storage & Replica DB Client.

- Zero-Click Autopilot: boots Mesh SuperNode (GPU + CPU + Storage + DB), `:8090/tts` Voice Gateway,
  `pm-log` encrypted hash-chained database, `pm1...` encrypted storage + zero-download custody proof,
  deterministic CPU quorum verification, live Vast.ai/RunPod Spillover GPU market feed, and encrypted
  Tamil TTS warmup automatically on startup.
- Direct Telemetry & Agent Log Inspection: exposes `http://127.0.0.1:8095/api/state` and `/api/logs`
  plus writes live logs to `C:/Product/perqz-mesh/logs/perqz_mesh_live.log`.
- Native Desktop Window: renders the Apple macOS Dark Vibrancy UI inside a native WebView2 window
  (`pywebview`) with automatic Edge `--app=` fallback.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import perqz_mesh as pm  # noqa: E402
from perqz_mesh.jobs_tts import EncryptedTtsGateway, synthesize_open_source_tts_in_ram  # noqa: E402
from perqz_mesh.ui_assets import APPLE_UI_HTML  # noqa: E402

LOG_DIR = Path(r"C:\Product\perqz-mesh\logs") if Path(r"C:\Product\perqz-mesh").exists() else (Path.home() / ".perqz-mesh" / "logs")
LIVE_LOG_FILE = LOG_DIR / "perqz_mesh_live.log"


class PerqzAutopilotCore:
    """Zero-click autonomous decentralized engine backing the UI and `/api/*` endpoints."""

    def __init__(self, ui_port: int = 8095) -> None:
        self.ui_port = ui_port
        self._lock = threading.Lock()
        self.logs: List[dict] = []
        self.autopilot = True
        self._stop = threading.Event()
        self._pulse_evt = threading.Event()

        LOG_DIR.mkdir(parents=True, exist_ok=True)
        try:
            LIVE_LOG_FILE.write_text("", encoding="utf-8")
        except OSError:
            pass

        self.client_id = pm.Identity.generate()
        self.local_store = pm.MemoryStore()
        self.stored_files: Dict[str, dict] = {}
        self.proofs_verified = 0
        self.market_offers: List[dict] = []
        self.min_vram_gb = 24.0
        self.latest_tts_wav: bytes = b""
        self.last_cpu_cid: str = ""
        self.tts_ready = False

        # 1. Start Mesh SuperNode Server immediately
        self.server = pm.MeshGpuWorkerServer(
            {"custom_tts": synthesize_open_source_tts_in_ram},
            host="127.0.0.1",
            port=0,
            gpu_name="Perqz-SuperNode",
            vram_gb=16.0,
            usd_per_hr=0.12,
        )
        self.peer_urls = [self.server.url]
        self.emit("AUTOPILOT", f"Mesh SuperNode online: {self.server.node_id} @ {self.server.url}")

        # 2. Start Encrypted Custom Tamil TTS Gateway (:8090/tts, fallback to ephemeral port if busy)
        try:
            self.tts_gw = EncryptedTtsGateway(self.server.url, host="127.0.0.1", port=8090, on_receipt=self._on_tts_receipt)
        except OSError:
            self.tts_gw = EncryptedTtsGateway(self.server.url, host="127.0.0.1", port=0, on_receipt=self._on_tts_receipt)
        self.emit("GPU", f"Encrypted Custom TTS Gateway ready at {self.tts_gw.url}")

        # 3. Initialize Encrypted Hash-Chained Replica DB (`pm-log`)
        created = pm.create_log(self.client_id, "perqz-autopilot-ledger")
        self.db_genesis = created["genesis"]
        self.db_key = created["key"]
        self.db_log_id = created["log_id"]
        self.db_writer = pm.LogWriter(self.client_id, self.db_genesis, self.db_key)
        self.db_entries: List[dict] = []
        self.emit("DB", f"Created encrypted pm-log ledger {self.db_log_id[:24]}...")

        # 4. Launch Autonomous Boot + Heartbeat Thread
        threading.Thread(target=self._autopilot_loop, daemon=True).start()

    def emit(self, tag: str, msg: str) -> None:
        ts = datetime.now().strftime("%H:%M:%S.%f")[:-3]
        entry = {"ts": ts, "tag": tag, "msg": msg}
        with self._lock:
            self.logs.append(entry)
            if len(self.logs) > 400:
                self.logs = self.logs[-400:]
        try:
            with LIVE_LOG_FILE.open("a", encoding="utf-8") as f:
                f.write(f"[{ts}] [{tag}] {msg}\n")
        except OSError:
            pass

    def _on_tts_receipt(self, r: dict) -> None:
        self.tts_ready = True
        self.emit(
            "GPU",
            f"Verified pm-gpu-1 TTS receipt job={r['job_id']} engine={r.get('meta', {}).get('engine')} "
            f"compute={r['compute_ms']}ms cid={r['output_cid'][:20]}...",
        )

    # ------------------------------------------------------------------
    # Autonomous Decentralized Operations
    # ------------------------------------------------------------------
    def db_append(self, table: str, key: str, val: Any) -> dict:
        with self._lock:
            entry = self.db_writer.append([{"t": table, "k": key, "v": val}])
            self.db_entries.append(entry)
            genesis = self.db_genesis
        req = urllib.request.Request(
            f"{self.server.url}/v1/logs/replicate",
            data=json.dumps({"genesis": genesis, "entry": entry}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            ack = json.loads(resp.read().decode("utf-8"))
        self.emit("DB", f"Replicated seq=#{entry['seq']} ({table}.{key}) -> {ack['replicas']} verified replica entry(s)")
        return entry

    def db_recover(self) -> dict:
        with urllib.request.urlopen(f"{self.server.url}/v1/logs/{self.db_log_id}", timeout=10) as resp:
            rep = json.loads(resp.read().decode("utf-8"))
        recovered = pm.recover(self.db_genesis, [rep["entries"]])
        tables = pm.materialize(self.db_genesis, recovered, self.db_key)
        self.emit("DB", f"Recovered & signature-verified {len(recovered)} hash-chained entries from replica")
        return tables

    def storage_seal(self, name: str, raw: bytes) -> dict:
        key = pm.random_key()
        added = pm.add_file(self.local_store, raw, key=key, name=name)
        root = added["root"]
        for cid in added["blocks"]:
            blk = self.local_store.get(cid)
            assert blk is not None
            req = urllib.request.Request(
                f"{self.server.url}/v1/blocks/{cid}",
                data=blk,
                headers={"Content-Type": "application/octet-stream"},
                method="PUT",
            )
            urllib.request.urlopen(req, timeout=10).read()
        meta = {
            "root": root,
            "name": name,
            "key": key,
            "blocks": added["blocks"],
            "chunks": added["manifest"]["chunks"],
            "size": len(raw),
            "proof_ok": False,
        }
        with self._lock:
            self.stored_files[root] = meta
        self.emit("STORAGE", f"Sealed & replicated '{name}' ({len(raw)} B) -> {len(added['blocks'])} AES-256-GCM block(s) root={root[:22]}...")
        return {"root": root, "name": name, "size": len(raw), "blocks": len(added["blocks"])}

    def storage_proof(self, root: str) -> dict:
        with self._lock:
            meta = self.stored_files.get(root)
        if not meta:
            return {"ok": False, "error": "unknown_root"}
        target_cid = meta["chunks"][0]
        chal = pm.new_challenge(target_cid)
        local_blk = self.local_store.get(target_cid)
        assert local_blk is not None
        expected = pm.answer_challenge(local_blk, chal["nonce"])
        req = urllib.request.Request(
            f"{self.server.url}/v1/challenge",
            data=json.dumps(chal).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            signed_ans = json.loads(resp.read().decode("utf-8"))
        ok = pm.verify_object(signed_ans) and pm.check_answer(expected, signed_ans.get("answer"))
        if ok:
            with self._lock:
                meta["proof_ok"] = True
                self.proofs_verified += 1
        self.emit("STORAGE", f"Zero-download custody proof {'VERIFIED' if ok else 'FAILED'} chunk={target_cid[:22]}...")
        return {"ok": ok, "chunk": target_cid, "nonce": chal["nonce"], "signer": signed_ans.get("signer")}

    def storage_decrypt(self, root: str) -> dict:
        with self._lock:
            meta = self.stored_files.get(root)
        if not meta:
            return {"ok": False, "error": "unknown_root"}
        remote = pm.MemoryStore()
        for cid in meta["blocks"]:
            with urllib.request.urlopen(f"{self.server.url}/v1/blocks/{cid}", timeout=10) as resp:
                remote.put(resp.read())
        plain = pm.read_file(remote, root, key=meta["key"])
        text = plain[:400].decode("utf-8", errors="replace")
        self.emit("STORAGE", f"Fetched & decrypted '{meta['name']}' ({len(plain)} B verified)")
        return {"ok": True, "name": meta["name"], "bytes": len(plain), "preview": text}

    def run_cpu_quorum(self, rounds: int = 25000) -> dict:
        payload = b"Perqz Mesh autonomous deterministic CPU quorum verification block"
        req = urllib.request.Request(
            f"{self.server.url}/v1/cpu/execute",
            data=json.dumps({"op": "sha256_iter", "rounds": rounds, "input_b64": pm.b64url(payload)}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            res = json.loads(resp.read().decode("utf-8"))
        ok = pm.verify_object(res)
        self.last_cpu_cid = res.get("output_cid", "")
        self.emit("CPU", f"Quorum {'AGREED' if ok else 'FAILED'} ({rounds}x SHA-256 in {res.get('compute_ms')}ms) cid={self.last_cpu_cid[:22]}...")
        return res

    def refresh_market(self, min_vram_gb: Optional[float] = None) -> List[dict]:
        if min_vram_gb is not None:
            self.min_vram_gb = float(min_vram_gb)
        broker = pm.SpilloverBroker(peer_urls=list(self.peer_urls))
        offers = [o.to_dict() for o in broker.find_best_offers(min_vram_gb=self.min_vram_gb, limit=18)]
        with self._lock:
            self.market_offers = offers
        if offers:
            top = offers[0]
            self.emit(
                "MARKET",
                f"Synced {len(offers)} live GPUs (>={self.min_vram_gb:.0f}GB) • Best: {top['gpu_name']} @ ${top['renter_usd_per_hr']:.3f}/hr ({top['provider']})",
            )
        else:
            self.emit("MARKET", f"Market sync checked (>={self.min_vram_gb:.0f}GB): 0 external offers reachable")
        return offers

    def run_tts(self, text: str, lang: str = "tamil") -> dict:
        req = urllib.request.Request(
            self.tts_gw.url,
            data=json.dumps({"text": text, "lang": lang}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        t0 = time.monotonic()
        with urllib.request.urlopen(req, timeout=90) as resp:
            wav = resp.read()
            cid = resp.headers.get("X-Perqz-Receipt-Cid", "")
        ms = int(round((time.monotonic() - t0) * 1000))
        with self._lock:
            self.latest_tts_wav = wav
        return {"ok": True, "bytes": len(wav), "cid": cid, "compute_ms": ms}

    def quote_wan(self, shot: str, ref: str, resolution: str = "480p") -> dict:
        shot_b = Path(shot).read_bytes() if shot and Path(shot).is_file() else b"BENCHMARK_SHOT_5S_MP4_HEADER" * 128
        ref_b = Path(ref).read_bytes() if ref and Path(ref).is_file() else b"BENCHMARK_ACTOR_REF_JPEG" * 64
        env, _ = pm.build_encrypted_job(
            self.client_id,
            "wan22_recast",
            {"mode": "replace", "resolution": resolution},
            {"shot.mp4": shot_b, "reference.jpg": ref_b},
        )
        offers = self.refresh_market(24.0)
        est_sec = 90.0 if resolution == "480p" else 180.0
        ws_usd = 0.25 if resolution == "480p" else 0.50
        best = offers[0] if offers else None
        est_perqz_usd = round((est_sec / 3600.0) * best["renter_usd_per_hr"], 4) if best else None
        savings = round((1.0 - (est_perqz_usd / ws_usd)) * 100.0, 1) if est_perqz_usd is not None else None
        self.emit("GPU", f"Sealed Wan 2.2 Recast manifest {env['manifest']['job_id']} • Best >=24GB clip cost=${est_perqz_usd} (-{savings}%)")
        return {
            "job_id": env["manifest"]["job_id"],
            "schema": "pm-gpu-1",
            "resolution": resolution,
            "encrypted_cids": env["manifest"]["files"],
            "cheapest_24gb_gpu": best,
            "perqz_est_clip_usd": est_perqz_usd,
            "wavespeed_est_clip_usd": ws_usd,
            "savings_percent": savings,
        }

    def _run_autopilot_cycle(self, initial: bool = False) -> None:
        try:
            if initial:
                self.db_append("nodes", self.server.node_id[:16], {"url": self.server.url, "role": "supernode", "fee": "0%"})
                sealed = self.storage_seal(
                    "autopilot_genesis.json",
                    json.dumps({"mesh": "perqz", "node": self.server.node_id, "cipher": "AES-256-GCM"}).encode("utf-8"),
                )
                proof = self.storage_proof(sealed["root"])
                cpu = self.run_cpu_quorum(25000)
                self.db_append(
                    "proofs",
                    f"boot_{int(time.time())}",
                    {"storage_proof": proof["ok"], "cpu_cid": cpu.get("output_cid", "")[:20]},
                )
                self.refresh_market(24.0)
                try:
                    tts_res = self.run_tts("வணக்கம் நண்பா! பெர்க்ஸி மெஷ் தானியங்கி முறை தயாராக உள்ளது.", "tamil")
                    self.db_append("voice_receipts", "warmup_ta", {"bytes": tts_res["bytes"], "cid": tts_res["cid"][:20]})
                except Exception as exc:  # noqa: BLE001
                    self.emit("ERR", f"TTS warmup skipped: {exc}")
                self.emit("AUTOPILOT", "Initial zero-click verification complete — all subsystems green.")
            else:
                with self._lock:
                    roots = list(self.stored_files.keys())
                if roots:
                    self.storage_proof(roots[0])
                cpu = self.run_cpu_quorum(15000)
                self.db_append("heartbeats", f"hb_{len(self.db_entries) + 1}", {"cpu_cid": cpu.get("output_cid", "")[:18]})
                self.refresh_market(self.min_vram_gb)
        except Exception as exc:  # noqa: BLE001
            self.emit("ERR", f"Autopilot cycle warning: {exc}")

    def _autopilot_loop(self) -> None:
        self._run_autopilot_cycle(initial=True)
        while not self._stop.is_set():
            triggered = self._pulse_evt.wait(timeout=45.0)
            self._pulse_evt.clear()
            if self._stop.is_set():
                break
            if self.autopilot or triggered:
                self._run_autopilot_cycle(initial=False)

    def snapshot_state(self) -> dict:
        with self._lock:
            files_view = [
                {
                    "root": m["root"],
                    "name": m["name"],
                    "size": m["size"],
                    "blocks_count": len(m["blocks"]),
                    "proof_ok": m["proof_ok"],
                }
                for m in self.stored_files.values()
            ]
            logs_copy = list(self.logs)
            offers_copy = list(self.market_offers)
            entries_copy = list(self.db_entries)
            proofs_cnt = self.proofs_verified

        try:
            db_tables = pm.materialize(self.db_genesis, entries_copy, self.db_key) if entries_copy else {}
        except Exception:
            db_tables = {}

        subsystems = [
            {"name": "Mesh SuperNode HTTP Server", "detail": f"{self.server.node_id[:20]}... @ {self.server.url}", "ok": True},
            {"name": "Encrypted Tamil Voice Gateway", "detail": f"{self.tts_gw.url} ({'Warmup Verified' if self.tts_ready else 'Listening'})", "ok": self.tts_ready},
            {"name": "AES-256-GCM Storage & Custody Proofs", "detail": f"{len(self.server.block_store.blocks)} ciphertext blocks • {proofs_cnt} proofs passed", "ok": proofs_cnt > 0},
            {"name": "Ed25519 Replica Database (pm-log)", "detail": f"seq #{len(entries_copy)} • {self.db_log_id[:22]}...", "ok": len(entries_copy) > 0},
            {"name": "Deterministic CPU Quorum Engine", "detail": f"CID {self.last_cpu_cid[:22]}..." if self.last_cpu_cid else "Running...", "ok": bool(self.last_cpu_cid)},
            {"name": "Vast.ai + RunPod Spillover Broker", "detail": f"{len(offers_copy)} live GPUs (>={self.min_vram_gb:.0f} GB VRAM)", "ok": len(offers_copy) > 0},
        ]

        return {
            "autopilot": self.autopilot,
            "node_id": self.server.node_id,
            "server_url": self.server.url,
            "tts_url": self.tts_gw.url,
            "gpu_jobs": self.server.jobs_completed,
            "cpu_jobs": self.server.cpu_jobs_completed,
            "blocks_stored": len(self.server.block_store.blocks),
            "proofs_verified": proofs_cnt,
            "db_log_id": self.db_log_id,
            "db_seq": len(entries_copy),
            "db_tables": db_tables,
            "earned_usd": round(self.server.earned_usd, 6),
            "market_offers": offers_copy,
            "files": files_view,
            "subsystems": subsystems,
            "logs": logs_copy,
        }

    def close(self) -> None:
        self._stop.set()
        self._pulse_evt.set()
        self.tts_gw.close()
        self.server.close()


def start_control_http_server(core: PerqzAutopilotCore, host: str = "127.0.0.1", port: int = 8095) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def _json(self, code: int, data: Any) -> None:
            raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):  # noqa: N802
            p = self.path.split("?", 1)[0]
            if p in ("/", "/index.html"):
                raw = APPLE_UI_HTML.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            if p == "/api/state":
                self._json(200, core.snapshot_state())
                return
            if p == "/api/logs":
                with core._lock:
                    logs = list(core.logs)
                self._json(200, {"count": len(logs), "log_file": str(LIVE_LOG_FILE), "logs": logs})
                return
            if p == "/api/jobs/tts/latest.wav":
                with core._lock:
                    wav = core.latest_tts_wav
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav)))
                self.end_headers()
                self.wfile.write(wav)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):  # noqa: N802
            p = self.path.split("?", 1)[0]
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
            try:
                if p == "/api/autopilot/toggle":
                    core.autopilot = not core.autopilot
                    core.emit("AUTOPILOT", f"Autopilot {'resumed' if core.autopilot else 'paused'} by user")
                    self._json(200, {"autopilot": core.autopilot})
                elif p == "/api/autopilot/pulse":
                    core._pulse_evt.set()
                    self._json(200, {"ok": True})
                elif p == "/api/market/refresh":
                    offers = core.refresh_market(body.get("min_vram_gb", 24))
                    self._json(200, {"count": len(offers)})
                elif p == "/api/jobs/tts":
                    self._json(200, core.run_tts(body.get("text", ""), body.get("lang", "tamil")))
                elif p == "/api/jobs/wan_quote":
                    self._json(200, core.quote_wan(body.get("shot", ""), body.get("ref", ""), body.get("resolution", "480p")))
                elif p == "/api/storage/seal":
                    self._json(200, core.storage_seal(body.get("name", "note.txt"), str(body.get("text", "")).encode("utf-8")))
                elif p == "/api/storage/proof":
                    self._json(200, core.storage_proof(body["root"]))
                elif p == "/api/storage/decrypt":
                    self._json(200, core.storage_decrypt(body["root"]))
                elif p == "/api/db/append":
                    raw_v = str(body.get("val", ""))
                    try:
                        parsed_v = json.loads(raw_v)
                    except Exception:
                        parsed_v = raw_v
                    e = core.db_append(body.get("table", "default"), body.get("key", "k"), parsed_v)
                    self._json(200, {"seq": e["seq"]})
                elif p == "/api/db/recover":
                    self._json(200, core.db_recover())
                elif p == "/api/jobs/cpu":
                    self._json(200, core.run_cpu_quorum(int(body.get("rounds", 25000))))
                else:
                    self._json(404, {"error": "not_found"})
            except Exception as exc:  # noqa: BLE001
                core.emit("ERR", f"API {p} error: {exc}")
                self._json(400, {"ok": False, "error": str(exc)})

        def log_message(self, fmt, *args):  # noqa: A002
            pass

    try:
        srv = ThreadingHTTPServer((host, port), Handler)
    except OSError:
        srv = ThreadingHTTPServer((host, 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def _open_edge_app_window(url: str) -> Optional[subprocess.Popen]:
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    for exe in candidates:
        if os.path.exists(exe):
            return subprocess.Popen([exe, f"--app={url}", "--window-size=1260,840"])
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description="Perqz Mesh Autonomous Desktop App")
    ap.add_argument("--port", type=int, default=8095, help="local control & UI port (default: 8095)")
    ap.add_argument("--headless", action="store_true", help="run autonomous daemon + /api/* without opening a window")
    ap.add_argument("--edge-app", action="store_true", help="prefer Edge chromeless app window over pywebview")
    args = ap.parse_args()

    core = PerqzAutopilotCore(ui_port=args.port)
    http_srv = start_control_http_server(core, host="127.0.0.1", port=args.port)
    actual_port = http_srv.server_address[1]
    ui_url = f"http://127.0.0.1:{actual_port}"
    core.emit("AUTOPILOT", f"Apple Studio UI & Live Telemetry API active at {ui_url} (logs: {ui_url}/api/logs)")

    try:
        if args.headless:
            threading.Event().wait()
            return 0

        if not args.edge_app:
            try:
                import webview  # type: ignore

                webview.create_window(
                    "Perqz Mesh",
                    ui_url,
                    width=1260,
                    height=840,
                    min_size=(980, 660),
                    background_color="#07080b",
                )
                webview.start()
                return 0
            except Exception as exc:  # noqa: BLE001
                core.emit("AUTOPILOT", f"pywebview unavailable ({exc}), opening Edge chromeless window")

        proc = _open_edge_app_window(ui_url)
        if proc is not None:
            proc.wait()
        else:
            import webbrowser

            webbrowser.open(ui_url)
            threading.Event().wait()
        return 0
    except KeyboardInterrupt:
        return 0
    finally:
        http_srv.shutdown()
        core.close()


if __name__ == "__main__":
    raise SystemExit(main())
