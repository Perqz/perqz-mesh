// Distributed, verified procedural video on P2P CPU compute — no GPU (ADR-015 Layer 3, "checked results").
//
// Each frame is one pm-wasm-1 job (module + 8-byte input). Every frame runs on QUORUM separate node
// identities; a frame is accepted only when those nodes AGREE on the same output hash (agree()), which
// is exactly how the mesh trusts work done by peers it doesn't control. Accepted RGB frames are muxed
// into an mp4 with ffmpeg (CPU). Deterministic in: same module + same input => same bytes on every node.
//
//   node examples/p2p-video/render.mjs [--w 128] [--h 72] [--frames 96] [--fps 24] [--scale 4]
//       [--nodes 3] [--quorum 2] [--out <file>] [--rSpeed n --gSpeed n --bSpeed n --rFreq n --gFreq n --bFreq n]
import { writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { buildVideoModule, frameInput } from "./generator.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE = new URL("../../packages/core/dist/index.js", import.meta.url).href;
const COMPUTE = new URL("../../packages/compute/dist/index.js", import.meta.url).href;
const { generateIdentity, cidOf } = await import(CORE);
const { executeJob, agree, jobIdOf } = await import(COMPUTE);

function argv() {
  const a = process.argv.slice(2), o = {};
  for (let i = 0; i < a.length; i++) if (a[i].startsWith("--")) o[a[i].slice(2)] = a[i + 1]?.startsWith("--") || a[i + 1] === undefined ? true : a[++i];
  return o;
}
const o = argv();
const num = (k, d) => (o[k] === undefined ? d : Number(o[k]));
const W = num("w", 128), H = num("h", 72), FRAMES = num("frames", 96), FPS = num("fps", 24);
const SCALE = num("scale", 4), NODES = num("nodes", 3), QUORUM = num("quorum", 2);
const OUT = resolve(o.out || `${HERE}/p2p-video.mp4`);
const style = {
  rSpeed: num("rSpeed", 4), gSpeed: num("gSpeed", 6), bSpeed: num("bSpeed", 9),
  rFreq: num("rFreq", 7), gFreq: num("gFreq", 3), bFreq: num("bFreq", 5),
};

// one shared content store (the bytes every node addresses by CID) + N node identities ("peers")
class Mem {
  m = new Map();
  async get(c) { return this.m.get(c) ?? null; }
  async put(d) { const c = cidOf(d); if (!this.m.has(c)) this.m.set(c, d); return c; }
}
const store = new Mem();
const nodes = Array.from({ length: NODES }, () => generateIdentity());

const { module, outputLen } = await buildVideoModule({ w: W, h: H });
const moduleCid = await store.put(module);
console.log(`module: ${module.length} bytes (pm-wasm-1), frame ${W}x${H} = ${outputLen} RGB bytes`);
console.log(`peers:  ${NODES} node identities, every frame verified by quorum=${QUORUM}`);

const raw = Buffer.alloc(outputLen * FRAMES);
let agreedFrames = 0;
const t0 = Date.now();
for (let f = 0; f < FRAMES; f++) {
  const inputCid = await store.put(frameInput(f, style));
  const spec = { v: 1, abi: "pm-wasm-1", module: moduleCid, input: inputCid };
  const jobId = jobIdOf(spec);
  const signers = Array.from({ length: QUORUM }, (_, k) => nodes[(f + k) % NODES]); // round-robin peers
  const results = [];
  for (const id of signers) results.push((await executeJob(spec, store, id, { sink: store })).result);
  const ok = agree(results, jobId, QUORUM);
  if (!ok) throw new Error(`frame ${f}: peers did not agree — frame rejected`);
  agreedFrames++;
  const bytes = await store.get(ok.output);
  if (bytes.length !== outputLen) throw new Error(`frame ${f}: wrong size ${bytes.length}`);
  Buffer.from(bytes).copy(raw, f * outputLen);
}
const genMs = Date.now() - t0;

mkdirSync(dirname(OUT), { recursive: true });
const rawPath = `${OUT}.rgb`;
writeFileSync(rawPath, raw);
const ff = spawnSync("ffmpeg", [
  "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", `${W}x${H}`, "-framerate", String(FPS),
  "-i", rawPath, "-vf", `scale=${W * SCALE}:${H * SCALE}:flags=neighbor`, "-pix_fmt", "yuv420p", OUT,
], { encoding: "utf-8" });
rmSync(rawPath, { force: true });
if (ff.status !== 0) throw new Error(`ffmpeg failed: ${(ff.stderr || "").slice(-400)}`);

const mp4 = readFileSync(OUT);
console.log(`\n=== P2P-generated video (no GPU) ===`);
console.log(`frames:  ${agreedFrames}/${FRAMES} agreed @ ${FPS}fps = ${(FRAMES / FPS).toFixed(1)}s, scaled to ${W * SCALE}x${H * SCALE}`);
console.log(`compute: CPU WASM sandbox, ${genMs}ms total (${(genMs / FRAMES).toFixed(0)}ms/frame), GPU used: none`);
console.log(`style:   ${JSON.stringify(style)}`);
console.log(`video:   ${OUT} (${(mp4.length / 1024).toFixed(1)} KiB)`);
console.log(`cid:     ${cidOf(new Uint8Array(mp4))}`);
