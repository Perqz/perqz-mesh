# Changelog

## Unreleased

- Peer-to-peer: `--discover` turns on gossip membership (nodes announce themselves and learn their peers'
  peers over `POST`/`GET /v1/peers`), so the overlay stays connected as nodes join and leave. `--replicate`
  turns on automatic re-replication: each node keeps the blocks and logs it holds on `--replication-factor`
  nodes (default 3) and heals under-replication when a holder drops out, driven by the block's closest-id
  primary so the work is not duplicated. New `MeshNode` options `discovery` and `replication`, and
  `MeshClient.hasBlock`/`putBlockTo`.

- `@perqz/mesh-web`: a browser build on Web Crypto, `fetch` and `WebSocket`, zero dependencies and no Node.
  Core, files, storage proofs, encrypted logs, the protobuf frame codec, a fetch client and a WebSocket client.
  Async API; byte-identical to the Node core (checked against `spec/vectors.json` and a live node).

- Native libraries for Rust (`rust/`), Java/Kotlin (`java/`), C#/.NET (`csharp/`) and Swift (`swift/`): core,
  files, storage proofs, encrypted logs, protobuf frames, HTTP and TCP clients. Each passes `spec/vectors.json`
  and a live interop test against the TypeScript node.

## 0.1.0

First public release.

- `@perqz/mesh-core`: `pm1` content IDs, ed25519 identities and signed objects, AES-256-GCM sealing, chunking
  and file manifests, canonical JSON.
- `@perqz/mesh-storage`: memory and filesystem block stores, files (plain or sealed), storage proofs.
- `@perqz/mesh-compute`: `pm-wasm-1` jobs in a worker sandbox with limits, signed receipts, quorum agreement.
- `@perqz/mesh-db`: single-writer encrypted, signed, hash-chained logs; replicas; fork detection; recovery;
  a small key-value database.
- `@perqz/mesh-wire`: dependency-free protobuf codec for `mesh.proto`, request/response frames, and transports
  for TCP, WebSocket (RFC 6455, client and server), WebRTC data channels and Janus text rooms.
- `@perqz/mesh-node`: one set of operations served over HTTP, TCP, WebSocket, WebRTC and Janus; replicating
  client; `connectNode()`; `perqz-mesh` CLI.
- Language-neutral protocol: `spec/PROTOCOL.md`, `proto/perqz/mesh/v1/mesh.proto`, `spec/vectors.json`.
- Python library `perqz-mesh` and Go module, both passing the shared vectors and a live interop test.
- `@perqz/mesh`: one package that re-exports all of the above.
