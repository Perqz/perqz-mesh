import { test } from "node:test";
import assert from "node:assert/strict";
import { generateIdentity, MeshError, signObject, utf8 } from "@perqz/mesh-core";
import {
  agree,
  buildRunModule,
  declaredMemory,
  executeJob,
  jobIdOf,
  type JobSpec,
  runWasm,
  spinModule,
  uppercaseModule,
  verifyResult,
} from "./index.js";

class Mem {
  m = new Map<string, Uint8Array>();
  async get(c: string) {
    return this.m.get(c) ?? null;
  }
  async put(d: Uint8Array) {
    const { cidOf } = await import("@perqz/mesh-core");
    const c = cidOf(d);
    this.m.set(c, d);
    return c;
  }
}

test("runs a sandboxed module", async () => {
  const out = await runWasm(uppercaseModule(), utf8("hello, mesh 42"));
  assert.equal(Buffer.from(out).toString(), "HELLO, MESH 42");
  assert.deepEqual(declaredMemory(uppercaseModule()), { min: 1, max: 16 });
});

test("grows memory for large input", async () => {
  const big = new Uint8Array(200_000).fill(97);
  const out = await runWasm(uppercaseModule(), big);
  assert.equal(out.length, big.length);
  assert.ok(out.every((b) => b === 65));
});

test("stops a job at its time limit", async () => {
  await assert.rejects(
    runWasm(spinModule(), new Uint8Array(0), { timeoutMs: 200, maxInputBytes: 10, maxOutputBytes: 10, maxMemoryMb: 16 }),
    (e: MeshError) => e.code === "timeout",
  );
});

test("refuses modules with imports, no memory maximum, or too much memory", async () => {
  await assert.rejects(runWasm(buildRunModule([0x20, 0], { importHostFunction: true }), new Uint8Array(0)), (e: MeshError) => e.code === "job_failed");
  await assert.rejects(runWasm(buildRunModule([0x20, 0], { maxPages: null }), new Uint8Array(0)), (e: MeshError) => e.code === "bad_module");
  await assert.rejects(runWasm(buildRunModule([0x20, 0], { maxPages: 65536 }), new Uint8Array(0)), (e: MeshError) => e.code === "memory_limit");
  await assert.rejects(runWasm(utf8("not wasm"), new Uint8Array(0)), (e: MeshError) => e.code === "bad_module");
});

test("signed results and quorum agreement", async () => {
  const store = new Mem();
  const spec: JobSpec = { v: 1, abi: "pm-wasm-1", module: await store.put(uppercaseModule()), input: await store.put(utf8("abc")) };
  const id = jobIdOf(spec);
  const nodes = [generateIdentity(), generateIdentity(), generateIdentity()];
  const results = [];
  for (const n of nodes) results.push((await executeJob(spec, store, n, { sink: store })).result);
  assert.ok(results.every((r) => verifyResult(r, id)));
  assert.equal(Buffer.from((await store.get(results[0]!.output))!).toString(), "ABC");

  const cheater = generateIdentity();
  const wrong = results[0]!.output.endsWith("a") ? results[0]!.output.replace(/.$/, "b") : results[0]!.output.replace(/.$/, "a");
  const lie = signObject(cheater, { v: 1 as const, job: id, output: wrong, outputSize: 3, ms: 1 });
  const forged = { ...results[1]!, output: lie.output }; // signature no longer matches
  assert.equal(agree([...results, lie, forged], id, 2)?.output, results[0]!.output);
  assert.equal(agree([results[0], results[0], lie], id, 2), null, "one node gets one vote");
  assert.equal(agree(results, id, 4), null);
  assert.equal(agree(results, id, 1, new Set([nodes[2]!.publicKey]))?.signers.length, 1);
});
