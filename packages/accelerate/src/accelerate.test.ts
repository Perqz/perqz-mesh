import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { cidOf, generateHybridKemKeyPair, generateIdentity, MeshError, randomKey, signObject, utf8 } from "@perqz/mesh-core";
import { addFile, MemoryBlockStore, readFile } from "@perqz/mesh-storage";
import {
  ACCELERATOR_KINDS,
  type AcceleratorCapability,
  type AccelJobSpec,
  type AccelRunner,
  accelJobIdOf,
  agreeAccel,
  buildDockerArgs,
  detectAccelerators,
  DockerAccelRunner,
  executeAccelJob,
  matchNodeAccelerators,
  openAccelPayload,
  openAccelPayloadForNode,
  parseNvidiaSmiCsv,
  sealAccelPayload,
  sealAccelPayloadForNode,
  signAcceleratorCapability,
  StubAccelRunner,
  validateAcceleratorCapability,
  validateAccelSpec,
  verifyAcceleratorCapability,
  verifyAccelResult,
} from "./index.js";

class Mem {
  m = new Map<string, Uint8Array>();
  async get(c: string) {
    return this.m.get(c) ?? null;
  }
  async put(d: Uint8Array) {
    const c = cidOf(d);
    this.m.set(c, d);
    return c;
  }
}

test("validates, signs, and verifies accelerator capabilities across all kinds", () => {
  const id = generateIdentity();
  for (const kind of ACCELERATOR_KINDS) {
    const cap: AcceleratorCapability = {
      v: 1,
      kind,
      vendor: "acme",
      model: `${kind.toUpperCase()}-100`,
      count: 2,
      memoryMb: 16384,
      capabilities: { fp16: true, int8: true, tops: 400 },
    };
    validateAcceleratorCapability(cap);
    const signed = signAcceleratorCapability(id, cap);
    assert.ok(verifyAcceleratorCapability(signed));

    const tampered = { ...signed, memoryMb: 65536 };
    assert.equal(verifyAcceleratorCapability(tampered), false);
  }

  assert.throws(
    () => validateAcceleratorCapability({ v: 1, kind: "quantum", vendor: "x", model: "y", count: 1, memoryMb: 1024 }),
    (e: MeshError) => e.code === "bad_accelerator",
  );
  assert.throws(
    () =>
      validateAcceleratorCapability({
        v: 1,
        kind: "gpu",
        vendor: "nvidia",
        model: "RTX 4090",
        count: 1,
        memoryMb: 24576,
        capabilities: { tops: 1321.5 },
      }),
    (e: MeshError) => e.code === "bad_accelerator",
  );
});

test("matchesAccelerator and matchNodeAccelerators filter and rank by memory capacity", () => {
  const smallGpu: AcceleratorCapability = {
    v: 1,
    kind: "gpu",
    vendor: "NVIDIA",
    model: "RTX 3060",
    count: 1,
    memoryMb: 12288,
    capabilities: { fp16: true, tops: 100 },
  };
  const bigGpu: AcceleratorCapability = {
    v: 1,
    kind: "gpu",
    vendor: "NVIDIA",
    model: "RTX 4090",
    count: 2,
    memoryMb: 24576,
    capabilities: { fp16: true, int8: true, tops: 1321 },
  };
  const npu: AcceleratorCapability = {
    v: 1,
    kind: "npu",
    vendor: "Qualcomm",
    model: "Hexagon",
    count: 1,
    memoryMb: 8192,
    capabilities: { int8: true, tops: 45 },
  };

  const matched = matchNodeAccelerators([smallGpu, npu, bigGpu], {
    kind: "gpu",
    vendor: "nvidia",
    minMemoryMb: 12000,
    capabilities: { fp16: true, tops: 50 },
  });
  assert.equal(matched.length, 2);
  assert.equal(matched[0]!.model, "RTX 4090");
  assert.equal(matched[1]!.model, "RTX 3060");

  const exactModel = matchNodeAccelerators([smallGpu, bigGpu], {
    kind: "gpu",
    model: "4090",
    minCount: 2,
  });
  assert.deepEqual(
    exactModel.map((m) => m.model),
    ["RTX 4090"],
  );
});

test("pm-accel-1 validation, stubbed runtime error, custom runner signed receipts, and quorum", async () => {
  const store = new Mem();
  const inputCid = await store.put(utf8("prompt: vanakkam"));
  const spec: AccelJobSpec = {
    v: 1,
    abi: "pm-accel-1",
    image: "ghcr.io/perqz/indic-parler-tts:v1",
    input: inputCid,
    accelerator: { kind: "gpu", minMemoryMb: 16384, capabilities: { fp16: true } },
    privacyTier: "isolated",
  };
  validateAccelSpec(spec);
  const jobId = accelJobIdOf(spec);

  const nodes = [generateIdentity(), generateIdentity(), generateIdentity()];
  const caps = nodes.map((n) =>
    signAcceleratorCapability(n, {
      v: 1,
      kind: "gpu",
      vendor: "nvidia",
      model: "RTX 4090",
      count: 1,
      memoryMb: 24576,
      capabilities: { fp16: true, tops: 1321 },
    }),
  );

  await assert.rejects(
    executeAccelJob(spec, store, nodes[0]!, caps[0]!, { runner: new StubAccelRunner() }),
    (e: MeshError) => e.code === "accel_runtime_unavailable",
  );

  const mockRunner: AccelRunner = {
    async run(_spec, input) {
      return utf8(Buffer.from(input).toString().toUpperCase());
    },
  };

  const results = [];
  for (let i = 0; i < nodes.length; i++) {
    const { result } = await executeAccelJob(spec, store, nodes[i]!, caps[i]!, {
      sink: store,
      runner: mockRunner,
    });
    results.push(result);
  }
  assert.ok(results.every((r) => verifyAccelResult(r, jobId)));
  assert.equal(Buffer.from((await store.get(results[0]!.output))!).toString(), "PROMPT: VANAKKAM");

  const cheater = generateIdentity();
  const wrong = results[0]!.output.endsWith("a")
    ? results[0]!.output.replace(/.$/, "b")
    : results[0]!.output.replace(/.$/, "a");
  const lie = signObject(cheater, {
    v: 1 as const,
    abi: "pm-accel-1" as const,
    job: jobId,
    output: wrong,
    outputSize: 16,
    ms: 1,
    acceleratorId: results[0]!.acceleratorId,
  });
  const forged = { ...results[1]!, output: lie.output };
  assert.equal(agreeAccel([...results, lie, forged], jobId, 2)?.output, results[0]!.output);
  assert.equal(agreeAccel([results[0], results[0], lie], jobId, 2), null);
  assert.equal(agreeAccel(results, jobId, 4), null);
});

test("DockerAccelRunner enforces isolation flags, streams stdin/stdout, and enforces timeouts", async () => {
  const cap: AcceleratorCapability = {
    v: 1,
    kind: "gpu",
    vendor: "nvidia",
    model: "RTX 4090",
    count: 1,
    memoryMb: 24576,
  };
  const spec: AccelJobSpec = {
    v: 1,
    abi: "pm-accel-1",
    image: "ghcr.io/perqz/worker@sha256:abc",
    input: "pm1ftze3os7wcrq4jxihmvmlopctynrmhs4d6tuexttaqzwfe4ltasa",
    accelerator: { kind: "gpu", minMemoryMb: 16384 },
    entrypoint: ["python3", "serve.py"],
  };
  const limits = { timeoutMs: 200, maxInputBytes: 1024, maxOutputBytes: 1024, maxMemoryMb: 4096 };
  const args = buildDockerArgs(spec, limits, cap);
  assert.ok(args.includes("--network=none"));
  assert.ok(args.includes("--read-only"));
  assert.ok(args.includes("--gpus"));
  assert.ok(args.includes("4096m"));

  let capturedCmd = "";
  let capturedArgs: string[] = [];
  const runner = new DockerAccelRunner({
    spawnFn: (cmd, a) => {
      capturedCmd = cmd;
      capturedArgs = a;
      const child = new EventEmitter() as ChildProcess & {
        stdin: PassThrough;
        stdout: PassThrough;
        stderr: PassThrough;
      };
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => true;
      const chunks: Buffer[] = [];
      child.stdin.on("data", (d: Buffer) => chunks.push(d));
      child.stdin.on("end", () => {
        child.stdout.end(Buffer.from(Buffer.concat(chunks).toString().toUpperCase()));
        child.emit("close", 0);
      });
      return child;
    },
  });

  const out = await runner.run(spec, utf8("hello docker"), limits, cap);
  assert.equal(capturedCmd, "docker");
  assert.deepEqual(capturedArgs, args);
  assert.equal(Buffer.from(out).toString(), "HELLO DOCKER");

  // Timeout kill path
  let killed = false;
  const slowRunner = new DockerAccelRunner({
    spawnFn: () => {
      const child = new EventEmitter() as ChildProcess & {
        stdin: PassThrough;
        stdout: PassThrough;
        stderr: PassThrough;
      };
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {
        killed = true;
        return true;
      };
      return child;
    },
  });
  await assert.rejects(
    slowRunner.run(spec, utf8("hang"), { ...limits, timeoutMs: 40 }, cap),
    (e: MeshError) => e.code === "timeout",
  );
  assert.equal(killed, true);
});

test("parseNvidiaSmiCsv, detectAccelerators, and sealAccelPayload/openAccelPayload", async () => {
  const csv = "NVIDIA GeForce RTX 4090, 24576\nNVIDIA GeForce RTX 4090, 24576\nNVIDIA L4, 23034\n";
  const parsed = parseNvidiaSmiCsv(csv);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.count, 2);
  assert.equal(parsed[0]!.memoryMb, 24576);
  assert.equal(parsed[1]!.model, "NVIDIA L4");

  const detected = await detectAccelerators(async () => ({ stdout: csv, stderr: "" }));
  assert.equal(detected.length, 2);
  const none = await detectAccelerators(async () => {
    throw new Error("not installed");
  });
  assert.deepEqual(none, []);

  const key = randomKey();
  const jobId = "pm1vckujcszn66zrxz57biksqf7uf4dtxaxmrcj3c6bs2ouqjqjn3zq";
  const sealed = sealAccelPayload(key, utf8("secret prompt"), jobId);
  assert.equal(Buffer.from(openAccelPayload(key, sealed, jobId)).toString(), "secret prompt");
  assert.throws(() => openAccelPayload(key, sealed, "pm1wrongjob"), (e: MeshError) => e.code === "decrypt_failed");

  const nodeKp = generateHybridKemKeyPair();
  const env = sealAccelPayloadForNode(nodeKp.publicKey, utf8("node-sealed"), jobId);
  assert.equal(Buffer.from(openAccelPayloadForNode(nodeKp, env, jobId)).toString(), "node-sealed");
});

test("executeAccelJob reassembles chunked manifest inputs and chunks large outputs", async () => {
  const store = new MemoryBlockStore();
  const bigInput = utf8("chunked-accel-input-".repeat(20));
  const { root: inputManifestCid } = await addFile(store, bigInput, { chunkSize: 32 });
  const id = generateIdentity();
  const cap = signAcceleratorCapability(id, {
    v: 1,
    kind: "gpu",
    vendor: "nvidia",
    model: "RTX 4090",
    count: 1,
    memoryMb: 24576,
  });
  const spec: AccelJobSpec = {
    v: 1,
    abi: "pm-accel-1",
    image: "ghcr.io/perqz/worker:v1",
    input: inputManifestCid,
    accelerator: { kind: "gpu", minMemoryMb: 16384 },
  };
  const { result } = await executeAccelJob(spec, store, id, cap, {
    sink: store,
    chunkOutput: true,
    runner: {
      async run(_spec, input) {
        return utf8(Buffer.from(input).toString().toUpperCase());
      },
    },
  });
  const reassembled = await readFile(store, result.output);
  assert.equal(Buffer.from(reassembled).toString(), Buffer.from(bigInput).toString().toUpperCase());
});

test(
  "DockerAccelRunner live E2E against local Docker daemon (set PM_DOCKER_E2E=1)",
  { skip: process.env.PM_DOCKER_E2E !== "1" },
  async () => {
    const store = new MemoryBlockStore();
    const inputCid = await store.put(utf8("hello live docker"));
    const id = generateIdentity();
    const cap = signAcceleratorCapability(id, {
      v: 1,
      kind: "other",
      vendor: "docker",
      model: "alpine-cat",
      count: 1,
      memoryMb: 512,
    });
    const spec: AccelJobSpec = {
      v: 1,
      abi: "pm-accel-1",
      image: "alpine:3.20",
      entrypoint: ["cat"],
      input: inputCid,
      accelerator: { kind: "other", minMemoryMb: 256 },
      limits: { timeoutMs: 15_000, maxMemoryMb: 256 },
    };
    const { result, output } = await executeAccelJob(spec, store, id, cap, {
      sink: store,
      runner: new DockerAccelRunner(),
    });
    assert.ok(verifyAccelResult(result, accelJobIdOf(spec)));
    assert.equal(Buffer.from(output).toString(), "hello live docker");
  },
);
