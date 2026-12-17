import { test } from "node:test";
import assert from "node:assert/strict";
import { cidOf, generateIdentity, MeshError, signObject, utf8 } from "@perqz/mesh-core";
import {
  ACCELERATOR_KINDS,
  type AcceleratorCapability,
  type AccelJobSpec,
  type AccelRunner,
  accelJobIdOf,
  agreeAccel,
  executeAccelJob,
  matchNodeAccelerators,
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
