import {
  assertCid,
  canonicalBytes,
  cidOf,
  decodeManifest,
  type Identity,
  MeshError,
  type Signed,
  signObject,
  verifyObject,
} from "@perqz/mesh-core";
import { addFile, MAX_BLOCK_SIZE, readFile } from "@perqz/mesh-storage";
import {
  type AcceleratorCapability,
  type AcceleratorRequirement,
  isAcceleratorKind,
  matchesAccelerator,
  type SignedAcceleratorCapability,
  verifyAcceleratorCapability,
} from "./capability.js";

export interface AccelJobLimits {
  timeoutMs: number;
  maxInputBytes: number;
  maxOutputBytes: number;
  maxMemoryMb: number;
}

export const DEFAULT_ACCEL_LIMITS: AccelJobLimits = {
  timeoutMs: 60_000,
  maxInputBytes: 256 * 1024 * 1024,
  maxOutputBytes: 256 * 1024 * 1024,
  maxMemoryMb: 8192,
};

export type AccelPrivacyTier = "isolated" | "tee";

/**
 * An accelerated job: run an isolated container `image` on `input` (content ID) using an accelerator
 * matching `accelerator`. ABI "pm-accel-1" is separate from CPU-only "pm-wasm-1".
 */
export interface AccelJobSpec {
  v: 1;
  abi: "pm-accel-1";
  image: string;
  input: string;
  accelerator: AcceleratorRequirement;
  entrypoint?: string[];
  privacyTier?: AccelPrivacyTier;
  limits?: Partial<AccelJobLimits>;
}

export interface AccelJobReceipt {
  v: 1;
  abi: "pm-accel-1";
  job: string;
  output: string;
  outputSize: number;
  ms: number;
  acceleratorId: string;
}

export type AccelJobResult = Signed<AccelJobReceipt>;

export function accelJobIdOf(spec: AccelJobSpec): string {
  return cidOf(canonicalBytes(spec));
}

export function validateAccelSpec(spec: unknown): asserts spec is AccelJobSpec {
  const s = spec as Partial<AccelJobSpec>;
  if (typeof s !== "object" || s === null || s.v !== 1 || s.abi !== "pm-accel-1") {
    throw new MeshError("bad_job", "expected { v: 1, abi: 'pm-accel-1', image, input, accelerator }");
  }
  if (typeof s.image !== "string" || !s.image.trim()) {
    throw new MeshError("bad_job", "image must be a non-empty string");
  }
  assertCid(s.input, "input");
  const req = s.accelerator as Partial<AcceleratorRequirement> | undefined;
  if (typeof req !== "object" || req === null || !isAcceleratorKind(req.kind)) {
    throw new MeshError("bad_job", "accelerator.kind must be gpu, npu, tpu, fpga, or other");
  }
  if (req.minMemoryMb !== undefined && (!Number.isSafeInteger(req.minMemoryMb) || req.minMemoryMb < 1)) {
    throw new MeshError("bad_job", "accelerator.minMemoryMb must be a positive integer");
  }
  if (req.minCount !== undefined && (!Number.isSafeInteger(req.minCount) || req.minCount < 1)) {
    throw new MeshError("bad_job", "accelerator.minCount must be a positive integer");
  }
  if (s.privacyTier !== undefined && s.privacyTier !== "isolated" && s.privacyTier !== "tee") {
    throw new MeshError("bad_job", "privacyTier must be 'isolated' or 'tee'");
  }
  if (s.entrypoint !== undefined && (!Array.isArray(s.entrypoint) || !s.entrypoint.every((x) => typeof x === "string"))) {
    throw new MeshError("bad_job", "entrypoint must be an array of strings");
  }
}

export function effectiveAccelLimits(spec: AccelJobSpec, nodeMax: Partial<AccelJobLimits> = {}): AccelJobLimits {
  const out = { ...DEFAULT_ACCEL_LIMITS };
  for (const k of Object.keys(out) as (keyof AccelJobLimits)[]) {
    out[k] = Math.min(spec.limits?.[k] ?? DEFAULT_ACCEL_LIMITS[k], nodeMax[k] ?? DEFAULT_ACCEL_LIMITS[k]);
  }
  return out;
}

export interface AccelBlockGetter {
  get(cid: string): Promise<Uint8Array | null>;
}

export interface AccelBlockPutter {
  put(data: Uint8Array): Promise<string>;
}

/**
 * Container/accelerator execution interface.
 * Real container runtime execution (Docker/Firecracker/TEE) is out of scope here; nodes inject a runner or
 * fall back to `StubAccelRunner`.
 */
export interface AccelRunner {
  run(
    spec: AccelJobSpec,
    input: Uint8Array,
    limits: AccelJobLimits,
    accelerator: AcceleratorCapability,
  ): Promise<Uint8Array>;
}

export class StubAccelRunner implements AccelRunner {
  async run(): Promise<Uint8Array> {
    throw new MeshError(
      "accel_runtime_unavailable",
      "container accelerator execution is stubbed; inject an AccelRunner to execute pm-accel-1 jobs",
    );
  }
}

export async function executeAccelJob(
  spec: AccelJobSpec,
  source: AccelBlockGetter,
  identity: Identity,
  accelerator: SignedAcceleratorCapability,
  opts: { sink?: AccelBlockPutter; nodeMax?: Partial<AccelJobLimits>; runner?: AccelRunner; chunkOutput?: boolean } = {},
): Promise<{ result: AccelJobResult; output: Uint8Array }> {
  validateAccelSpec(spec);
  if (!verifyAcceleratorCapability(accelerator)) {
    throw new MeshError("bad_accelerator", "accelerator capability signature is invalid");
  }
  if (!matchesAccelerator(accelerator, spec.accelerator)) {
    throw new MeshError("accelerator_mismatch", "node accelerator does not satisfy job requirements");
  }
  const rawInput = await source.get(spec.input);
  if (!rawInput || cidOf(rawInput) !== spec.input) {
    throw new MeshError("not_found", spec.input);
  }
  let input = rawInput;
  try {
    decodeManifest(rawInput);
    input = await readFile(source, spec.input);
  } catch (err) {
    if (err instanceof MeshError && err.code !== "bad_manifest") throw err;
  }
  const limits = effectiveAccelLimits(spec, opts.nodeMax);
  if (input.length > limits.maxInputBytes) {
    throw new MeshError("input_too_large");
  }

  const started = Date.now();
  const runner = opts.runner ?? new StubAccelRunner();
  const output = await runner.run(spec, input, limits, accelerator);
  if (output.length > limits.maxOutputBytes) {
    throw new MeshError("output_too_large");
  }
  let outputCid: string;
  if (opts.sink) {
    if (opts.chunkOutput || output.length > MAX_BLOCK_SIZE) {
      outputCid = (await addFile(opts.sink, output)).root;
    } else {
      outputCid = await opts.sink.put(output);
    }
  } else {
    outputCid = cidOf(output);
  }
  const { signer: _s, sig: _sig, ...unsignedCap } = accelerator;
  const receipt: AccelJobReceipt = {
    v: 1,
    abi: "pm-accel-1",
    job: accelJobIdOf(spec),
    output: outputCid,
    outputSize: output.length,
    ms: Date.now() - started,
    acceleratorId: cidOf(canonicalBytes(unsignedCap)),
  };
  return { result: signObject(identity, receipt), output };
}

export function verifyAccelResult(result: unknown, jobId?: string): result is AccelJobResult {
  const r = result as Partial<AccelJobResult>;
  return (
    typeof r === "object" &&
    r !== null &&
    r.v === 1 &&
    r.abi === "pm-accel-1" &&
    typeof r.job === "string" &&
    typeof r.output === "string" &&
    typeof r.acceleratorId === "string" &&
    (jobId === undefined || r.job === jobId) &&
    verifyObject(r)
  );
}

export function agreeAccel(
  results: unknown[],
  jobId: string,
  quorum: number,
  trusted?: ReadonlySet<string>,
): { output: string; signers: string[] } | null {
  const byOutput = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const r of results) {
    if (!verifyAccelResult(r, jobId)) continue;
    if (trusted && !trusted.has(r.signer)) continue;
    if (seen.has(r.signer)) continue;
    seen.add(r.signer);
    const set = byOutput.get(r.output) ?? new Set<string>();
    set.add(r.signer);
    byOutput.set(r.output, set);
  }
  let best: { output: string; signers: string[] } | null = null;
  for (const [output, signers] of byOutput) {
    if (signers.size >= quorum && (!best || signers.size > best.signers.length)) {
      best = { output, signers: [...signers] };
    }
  }
  return best;
}
