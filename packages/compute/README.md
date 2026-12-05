# @perqz/mesh-compute

Sandboxed WebAssembly jobs (`pm-wasm-1`) with time and memory limits, signed receipts and quorum agreement.

Part of [Perqz Mesh](https://github.com/sankar2389/perqz-mesh): content-addressed storage, checked compute and
encrypted database replicas across many nodes. Apache-2.0.

```sh
npm install @perqz/mesh-compute
```

```ts
import { runWasm, uppercaseModule } from "@perqz/mesh-compute";
const out = await runWasm(uppercaseModule(), new TextEncoder().encode("hi")); // "HI"
```

`pm-wasm-1`: the module imports nothing, exports `memory` with a declared maximum, and exports
`run(inputLength) -> outputLength`. Input is written at offset 0; output is read from offset 0.
