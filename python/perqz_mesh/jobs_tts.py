"""Job #1: Encrypted Self-Hosted Custom Tamil/Indian Voice TTS over `perqz-mesh` (`pm-gpu-1`).

Runs:
1. GPU Worker Handler (`custom_tts`): decrypts `{text, lang, voice_prompt}` (+ optional `ref_wav`
   for cloning) strictly in RAM, synthesizes 24 kHz s16le mono WAV via:
   - `ai4bharat/indic-parler-tts` (GPU open-source Indian/Tamil controllable voice) if installed,
   - or `facebook/mms-tts-tam` / `mms-tts-eng` (HuggingFace VITS, open-source offline),
   - or `edge-tts` + in-memory `ffmpeg` fallback for zero-GPU smoke testing,
   and seals the WAV output with a signed `pm-gpu-receipt-1` receipt.
2. Local HTTP Gateway (`http://127.0.0.1:8090/tts`): plug-and-play endpoint for
   `companion_device_chat.py --custom-tts-url http://127.0.0.1:8090/tts` and `app.py`.
   Every request is AES-256-GCM sealed, dispatched to the configured peer/spillover GPU worker,
   verified via Ed25519 receipt, decrypted in RAM, and streamed to the Perqzi companion device.

CLI:
  # Start local encrypted mesh TTS gateway + embedded worker (for immediate live test with app.py):
  python -m perqz_mesh.jobs_tts --self-test-gateway --port 8090

  # Connect local gateway on :8090 to a remote peer/spillover GPU worker:
  python -m perqz_mesh.jobs_tts --worker-url http://<gpu-worker-ip>:8091 --port 8090

  # Run standalone GPU worker on a rented/peer GPU machine:
  python -m perqz_mesh.jobs_tts --serve-worker --port 8091 --gpu-name "RTX 4090" --vram 24
"""
from __future__ import annotations

import argparse
import asyncio
import io
import json
import shutil
import subprocess
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Optional, Tuple

from .core import Identity
from .gpu_market import MeshGpuWorkerServer, dispatch_to_worker

_MODEL_CACHE: Dict[str, Any] = {}


def _pcm_to_wav24k(pcm_s16le: bytes, samplerate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(samplerate)
        w.writeframes(pcm_s16le)
    return buf.getvalue()


def _resample_wav_to_24k(wav_or_mp3_bytes: bytes, input_fmt: Optional[str] = None) -> bytes:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return wav_or_mp3_bytes
    cmd = [ffmpeg, "-y"]
    if input_fmt:
        cmd.extend(["-f", input_fmt])
    cmd.extend(["-i", "pipe:0", "-ar", "24000", "-ac", "1", "-f", "wav", "pipe:1"])
    proc = subprocess.run(cmd, input=wav_or_mp3_bytes, capture_output=True, check=True)
    return proc.stdout


def synthesize_open_source_tts_in_ram(params: Dict[str, Any], files: Dict[str, bytes]) -> Tuple[bytes, Dict[str, Any]]:
    """GPU worker synthesis handler: runs strictly in RAM, zero disk files written."""
    text = str(params.get("text") or "").strip()
    lang = str(params.get("lang") or "tamil").lower()
    voice_prompt = str(
        params.get("voice_prompt")
        or "A warm, friendly Chennai Tamil speaker with clear natural conversational pace and clean audio."
    )
    if not text:
        return _pcm_to_wav24k(b"\x00\x00" * 2400), {"engine": "silence"}

    # 1. Try AI4Bharat Indic-Parler-TTS (open-source controllable Tamil/Indian voice on GPU)
    try:
        import numpy as np
        import torch
        from parler_tts import ParlerTTSForConditionalGeneration
        from transformers import AutoTokenizer

        if "indic_parler" not in _MODEL_CACHE:
            device = "cuda:0" if torch.cuda.is_available() else "cpu"
            model_id = "ai4bharat/indic-parler-tts"
            mdl = ParlerTTSForConditionalGeneration.from_pretrained(model_id).to(device).eval()
            p_tok = AutoTokenizer.from_pretrained(model_id)
            d_tok = AutoTokenizer.from_pretrained(mdl.config.text_encoder._name_or_path)
            _MODEL_CACHE["indic_parler"] = (mdl, p_tok, d_tok, device)
        mdl, p_tok, d_tok, device = _MODEL_CACHE["indic_parler"]
        desc_ids = d_tok(voice_prompt, return_tensors="pt").to(device)
        prompt_ids = p_tok(text, return_tensors="pt").to(device)
        with torch.no_grad():
            audio = mdl.generate(
                input_ids=desc_ids.input_ids,
                attention_mask=desc_ids.attention_mask,
                prompt_input_ids=prompt_ids.input_ids,
                prompt_attention_mask=prompt_ids.attention_mask,
            ).cpu().numpy().squeeze()
        sr = int(mdl.config.sampling_rate)
        peak = max(1e-6, float(np.abs(audio).max()))
        pcm16 = ((audio / peak) * 0.9 * 32767.0).astype(np.int16).tobytes()
        raw_wav = _pcm_to_wav24k(pcm16, samplerate=sr)
        wav24 = _resample_wav_to_24k(raw_wav) if sr != 24000 else raw_wav
        return wav24, {"engine": "ai4bharat/indic-parler-tts", "device": device}
    except Exception:
        pass

    # 2. Try Meta MMS-TTS (HuggingFace VITS, open-source offline Tamil/English)
    try:
        import numpy as np
        import torch
        from transformers import AutoTokenizer, VitsModel

        hf_id = "facebook/mms-tts-tam" if lang in ("tamil", "ta") else "facebook/mms-tts-eng"
        cache_key = f"mms:{hf_id}"
        if cache_key not in _MODEL_CACHE:
            device = "cuda:0" if torch.cuda.is_available() else "cpu"
            tok = AutoTokenizer.from_pretrained(hf_id)
            mdl = VitsModel.from_pretrained(hf_id).to(device).eval()
            _MODEL_CACHE[cache_key] = (tok, mdl, device)
        tok, mdl, device = _MODEL_CACHE[cache_key]
        inputs = tok(text, return_tensors="pt").to(device)
        with torch.no_grad():
            audio = mdl(**inputs).waveform[0].cpu().numpy()
        sr = int(mdl.config.sampling_rate)
        peak = max(1e-6, float(np.abs(audio).max()))
        pcm16 = ((audio / peak) * 0.9 * 32767.0).astype(np.int16).tobytes()
        raw_wav = _pcm_to_wav24k(pcm16, samplerate=sr)
        wav24 = _resample_wav_to_24k(raw_wav) if sr != 24000 else raw_wav
        return wav24, {"engine": hf_id, "device": device}
    except Exception:
        pass

    # 3. In-memory neural fallback (`edge-tts` -> `ffmpeg` 24 kHz WAV in RAM, zero disk writes)
    import edge_tts

    voice = "ta-IN-PallaviNeural" if lang in ("tamil", "ta", "tanglish") else "en-IN-NeerjaNeural"

    async def _collect_mp3() -> bytes:
        comm = edge_tts.Communicate(text, voice=voice)
        out = bytearray()
        async for chunk in comm.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                out.extend(chunk["data"])
        return bytes(out)

    mp3_bytes = asyncio.run(_collect_mp3())
    wav24 = _resample_wav_to_24k(mp3_bytes, input_fmt="mp3")
    return wav24, {"engine": f"edge-tts:{voice}"}


class EncryptedTtsGateway:
    """Local HTTP gateway (`POST /tts`) that seals requests to a `pm-gpu-1` worker and returns 24 kHz WAV."""

    def __init__(
        self,
        worker_url: str,
        host: str = "127.0.0.1",
        port: int = 8090,
        reference_wav: Optional[bytes] = None,
        on_receipt: Optional[Callable[[dict], None]] = None,
    ) -> None:
        self.client_id = Identity.generate()
        self.worker_url = worker_url
        self.reference_wav = reference_wav
        self.on_receipt = on_receipt
        self.last_receipt: Optional[dict] = None
        gw_ref = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                if self.path.rstrip("/") != "/tts":
                    self.send_response(404)
                    self.end_headers()
                    return
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                files = {"ref.wav": gw_ref.reference_wav} if gw_ref.reference_wav else {}
                wav_bytes, receipt = dispatch_to_worker(
                    gw_ref.worker_url,
                    gw_ref.client_id,
                    "custom_tts",
                    {
                        "text": payload.get("text", ""),
                        "lang": payload.get("lang", "tamil"),
                        "voice_prompt": payload.get("voice_prompt", ""),
                    },
                    files,
                    timeout=120.0,
                )
                gw_ref.last_receipt = receipt
                if gw_ref.on_receipt:
                    gw_ref.on_receipt(receipt)
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav_bytes)))
                self.send_header("X-Perqz-Receipt-Cid", receipt.get("output_cid", ""))
                self.end_headers()
                self.wfile.write(wav_bytes)

            def log_message(self, fmt, *args):  # noqa: A002
                pass

        self._srv = ThreadingHTTPServer((host, port), Handler)
        self.host = host
        self.port = self._srv.server_address[1]
        self.url = f"http://{self.host}:{self.port}/tts"
        threading.Thread(target=self._srv.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._srv.shutdown()


def main() -> int:
    ap = argparse.ArgumentParser(description="Perqz Mesh Encrypted Custom Tamil Voice TTS Worker & Gateway")
    ap.add_argument("--serve-worker", action="store_true", help="run `pm-gpu-1` GPU worker daemon")
    ap.add_argument("--self-test-gateway", action="store_true", help="run both embedded encrypted worker + local :8090/tts gateway")
    ap.add_argument("--worker-url", default=None, help="remote `pm-gpu-1` worker URL for the local /tts gateway")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8090)
    ap.add_argument("--gpu-name", default="Custom-TTS-Worker")
    ap.add_argument("--vram", type=float, default=16.0)
    ap.add_argument("--rate", type=float, default=0.12, help="USD/hr host rate")
    args = ap.parse_args()

    if args.serve_worker:
        srv = MeshGpuWorkerServer(
            {"custom_tts": synthesize_open_source_tts_in_ram},
            host=args.host,
            port=args.port,
            gpu_name=args.gpu_name,
            vram_gb=args.vram,
            usd_per_hr=args.rate,
        )
        print(f"[pm-gpu-1 worker] node={srv.node_id} listening at {srv.url} (0% host fee)", flush=True)
        threading.Event().wait()
        return 0

    embedded_worker = None
    worker_url = args.worker_url
    if args.self_test_gateway or not worker_url:
        embedded_worker = MeshGpuWorkerServer(
            {"custom_tts": synthesize_open_source_tts_in_ram},
            host="127.0.0.1",
            port=0,
            gpu_name=args.gpu_name,
            vram_gb=args.vram,
            usd_per_hr=args.rate,
        )
        worker_url = embedded_worker.url
        print(f"[embedded pm-gpu-1 worker] {worker_url} (node={embedded_worker.node_id})", flush=True)

    def _log_receipt(r: dict) -> None:
        print(
            f"[verified receipt] job={r['job_id']} worker={r['worker_node']} "
            f"engine={r.get('meta', {}).get('engine')} compute={r['compute_ms']}ms cid={r['output_cid'][:18]}...",
            flush=True,
        )

    gw = EncryptedTtsGateway(worker_url, host=args.host, port=args.port, on_receipt=_log_receipt)
    print(f"[Perqz Custom TTS Gateway] ready -> paste {gw.url} into app.py Custom TTS URL", flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        gw.close()
        if embedded_worker:
            embedded_worker.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
