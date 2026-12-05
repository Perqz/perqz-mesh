# Changelog

## 0.1.0

First public release.

- `@perqz/mesh-core`: `pm1` content IDs, ed25519 identities and signed objects, AES-256-GCM sealing, chunking
  and file manifests, canonical JSON.
- `@perqz/mesh-storage`: memory and filesystem block stores, files (plain or sealed), storage proofs.
- `@perqz/mesh-compute`: `pm-wasm-1` jobs in a worker sandbox with limits, signed receipts, quorum agreement.
- `@perqz/mesh-db`: single-writer encrypted, signed, hash-chained logs; replicas; fork detection; recovery;
  a small key-value database.
- `@perqz/mesh-node`: HTTP node, replicating client, `perqz-mesh` CLI.
- `@perqz/mesh`: one package that re-exports all of the above.
