import { Worker } from "node:worker_threads";
import {
  assertCid,
  canonicalBytes,
  cidOf,
  type Identity,
  MeshError,
  type Signed,
  signObject,
  verifyObject,
} from "@perqz/mesh-core";
import { declaredMemory } from "./wasm.js";

export interface JobLimits {
  timeoutMs: number;
  maxInputBytes: number;
  maxOutputBytes: number;
  maxMemoryMb: number;
}

export const DEFAULT_LIMITS: JobLimits = {
  timeoutMs: 10_000,
  maxInputBytes: 16 * 1024 * 1024,
  maxOutputBytes: 16 * 1024 * 1024,
  maxMemoryMb: 256,
};

/**
 * A job: run WebAssembly `module` on `input` (both content IDs). ABI "pm-wasm-1": the module defines and exports
 * `memory` with a declared maximum, imports nothing, and exports `run(inputLength) -> outputLength`; input is
 * written at offset 0 and output read from offset 0. Same module + same input = same output on any node.
 */
export interface JobSpec {
  v: 1;
  abi: "pm-wasm-1";
  module: string;
  input: string;
  limits?: Partial<JobLimits>;
}

export interface JobReceipt {
  v: 1;
  job: string;
  output: string;
  outputSize: number;
  ms: number;
}
export type JobResult = Signed<JobReceipt>;

export function jobIdOf(spec: JobSpec): string {
  return cidOf(canonicalBytes(spec));
}

export function validateSpec(spec: unknown): asserts spec is JobSpec {
  const s = spec as Partial<JobSpec>;
  if (typeof s !== "object" || s === null || s.v !== 1 || s.abi !== "pm-wasm-1") {
    throw new MeshError("bad_job", "expected { v: 1, abi: 'pm-wasm-1', module, input }");
  }
  assertCid(s.module, "module");
  assertCid(s.input, "input");
}

/** The job's own limits, never above what this node allows. */
export function effectiveLimits(spec: JobSpec, nodeMax: Partial<JobLimits> = {}): JobLimits {
  const out = { ...DEFAULT_LIMITS };
  for (const k of Object.keys(out) as (keyof JobLimits)[]) {
    out[k] = Math.min(spec.limits?.[k] ?? DEFAULT_LIMITS[k], nodeMax[k] ?? DEFAULT_LIMITS[k]);
  }
  return out;
}

const PAGE = 65536;

/** Runs a module in a separate worker thread, killed at the time limit. */
export function runWasm(module: Uint8Array, input: Uint8Array, limits: JobLimits = DEFAULT_LIMITS): Promise<Uint8Array> {
  if (input.length > limits.maxInputBytes) return Promise.reject(new MeshError("input_too_large"));
  const maxMemoryBytes = limits.maxMemoryMb * 1024 * 1024;
  let mem: ReturnType<typeof declaredMemory>;
  try {
    mem = declaredMemory(module);
  } catch (e) {
    return Promise.reject(e);
  }
  if (!mem) return Promise.reject(new MeshError("bad_module", "module must define its own memory"));
  if (mem.max === undefined) return Promise.reject(new MeshError("bad_module", "memory must declare a maximum"));
  if (mem.max * PAGE > maxMemoryBytes) {
    return Promise.reject(new MeshError("memory_limit", `module may grow to ${mem.max * 64} KiB`));
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), {
      workerData: { module, input, maxOutputBytes: limits.maxOutputBytes, maxMemoryBytes },
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new MeshError("timeout", `job ran longer than ${limits.timeoutMs} ms`))),
      limits.timeoutMs,
    );
    worker.once("message", (m: { ok: boolean; output?: Uint8Array; error?: string }) =>
      finish(() => (m.ok ? resolve(new Uint8Array(m.output!)) : reject(new MeshError("job_failed", m.error)))),
    );
    worker.once("error", (e) => finish(() => reject(new MeshError("job_failed", e.message))));
    worker.once("exit", (code) => finish(() => reject(new MeshError("job_failed", `worker exited (${code})`))));
  });
}

export interface BlockGetter {
  get(cid: string): Promise<Uint8Array | null>;
}
export interface BlockPutter {
  put(data: Uint8Array): Promise<string>;
}

/** Fetches the job's module and input, runs it, optionally stores the output, and signs a receipt. */
export async function executeJob(
  spec: JobSpec,
  source: BlockGetter,
  identity: Identity,
  opts: { sink?: BlockPutter; nodeMax?: Partial<JobLimits> } = {},
): Promise<{ result: JobResult; output: Uint8Array }> {
  validateSpec(spec);
  const fetch = async (cid: string) => {
    const b = await source.get(cid);
    if (!b || cidOf(b) !== cid) throw new MeshError("not_found", cid);
    return b;
  };
  const [module, input] = [await fetch(spec.module), await fetch(spec.input)];
  const started = Date.now();
  const output = await runWasm(module, input, effectiveLimits(spec, opts.nodeMax));
  const outputCid = opts.sink ? await opts.sink.put(output) : cidOf(output);
  const receipt: JobReceipt = { v: 1, job: jobIdOf(spec), output: outputCid, outputSize: output.length, ms: Date.now() - started };
  return { result: signObject(identity, receipt), output };
}

export function verifyResult(result: unknown, jobId?: string): result is JobResult {
  const r = result as Partial<JobResult>;
  return (
    typeof r === "object" &&
    r !== null &&
    r.v === 1 &&
    typeof r.job === "string" &&
    typeof r.output === "string" &&
    (jobId === undefined || r.job === jobId) &&
    verifyObject(r)
  );
}

/**
 * Result checking by agreement: accept an output only when at least `quorum` different nodes signed the same
 * output for this job. Returns null when no output reaches the quorum.
 */
export function agree(
  results: unknown[],
  jobId: string,
  quorum: number,
  trusted?: ReadonlySet<string>,
): { output: string; signers: string[] } | null {
  const byOutput = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const r of results) {
    if (!verifyResult(r, jobId)) continue;
    if (trusted && !trusted.has(r.signer)) continue;
    if (seen.has(r.signer)) continue; // one vote per node
    seen.add(r.signer);
    const set = byOutput.get(r.output) ?? new Set<string>();
    set.add(r.signer);
    byOutput.set(r.output, set);
  }
  let best: { output: string; signers: string[] } | null = null;
  for (const [output, signers] of byOutput) {
    if (signers.size >= quorum && (!best || signers.size > best.signers.length)) best = { output, signers: [...signers] };
  }
  return best;
}
