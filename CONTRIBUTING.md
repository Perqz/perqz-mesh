# Contributing

1. Node.js 20 or later. `npm install`, then `npm test` (builds and runs every package's tests).
2. Keep runtime dependencies at zero: Node's built-in `crypto`, `http`, `fs` and WebAssembly only.
3. Anything that is hashed or signed goes through `canonicalJson`. Changing a format means a new version tag
   (`pm2`, `pm-wasm-2`, ...), never a silent change to an existing one.
4. Add a test for every behaviour change, including the refusal cases (bad signature, wrong hash, over a limit).
5. By contributing you agree that your contribution is licensed under the Apache License 2.0.
