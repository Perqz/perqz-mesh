# Contributing

1. Node.js 20 or later. `npm install`, then `npm test` (builds and runs every package's tests). Python:
   `cd python && python -m unittest discover -s tests`. Go: `cd go && go test ./...`. Rust: `cd rust && cargo test`.
   Java: see `java/README.md` (plain `javac`). C#: `cd csharp/tests/PerqzMesh.Tests && dotnet run`. Swift:
   `cd swift && swift test`. Live interop: `scripts/live-node.sh <command>` starts a node and sets `PM_LIVE_*`.
2. Keep runtime dependencies at zero in the TypeScript packages (Node built-ins only), the Go module
   (standard library only), Java (JDK only) and Python (only `cryptography`). Rust, C# and Swift keep to the small
   crypto/HTTP sets in their manifests. Test-only dependencies are fine.
3. Anything that is hashed or signed goes through `canonicalJson`. Changing a format means a new version tag
   (`pm2`, `pm-wasm-2`, ...), never a silent change to an existing one.
4. Add a test for every behaviour change, including the refusal cases (bad signature, wrong hash, over a limit).
5. A new language library lives in its own folder (like `python/`, `go/` or `rust/`) and must pass every section of
   `spec/vectors.json` it implements. A protocol change means updating `spec/PROTOCOL.md`, `proto/`, and
   regenerating vectors with `node scripts/vectors.mjs`.
6. By contributing you agree that your contribution is licensed under the Apache License 2.0.
