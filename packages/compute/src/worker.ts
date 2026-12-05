import { parentPort, workerData } from "node:worker_threads";

// Minimal typing for the WebAssembly global (not in every @types/node version).
interface WasmMemory {
  buffer: ArrayBuffer;
  grow(pages: number): number;
}
const WA = (globalThis as unknown as {
  WebAssembly: {
    Module: { new (bytes: Uint8Array): object; imports(m: object): unknown[] };
    Instance: new (m: object, imports: object) => { exports: Record<string, unknown> };
    Memory: new (...a: never[]) => WasmMemory;
  };
}).WebAssembly;

// Runs one pm-wasm-1 job. No host functions are given to the module, so it cannot reach files, network or time.
const { module, input, maxOutputBytes, maxMemoryBytes } = workerData as {
  module: Uint8Array;
  input: Uint8Array;
  maxOutputBytes: number;
  maxMemoryBytes: number;
};

try {
  const mod = new WA.Module(module);
  if (WA.Module.imports(mod).length > 0) throw new Error("module imports are not allowed");
  const instance = new WA.Instance(mod, {});
  const memory = instance.exports.memory as WasmMemory;
  const run = instance.exports.run;
  if (!(memory instanceof WA.Memory) || typeof run !== "function") {
    throw new Error("module must export `memory` and `run`");
  }
  const page = 65536;
  const needPages = Math.ceil(input.length / page);
  const havePages = memory.buffer.byteLength / page;
  if (needPages > havePages) memory.grow(needPages - havePages);
  new Uint8Array(memory.buffer).set(input, 0);
  const outLen = (run as (n: number) => number)(input.length) >>> 0;
  if (memory.buffer.byteLength > maxMemoryBytes) throw new Error("memory limit exceeded");
  if (outLen > maxOutputBytes) throw new Error("output limit exceeded");
  if (outLen > memory.buffer.byteLength) throw new Error("output length beyond memory");
  const output = new Uint8Array(memory.buffer.slice(0, outLen));
  parentPort!.postMessage({ ok: true, output }, [output.buffer]);
} catch (e) {
  parentPort!.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
}
