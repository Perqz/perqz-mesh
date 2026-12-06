# Changelog

## Unreleased

- Benchmark (`bench/`): a capability matrix and runnable microbenchmarks comparing Perqz Mesh with GunDB and
  OrbitDB across write→remote-read latency, throughput, bytes-on-wire, cold-start sync and offline-reconnect
  convergence. Perqz Mesh always runs; the Gun and OrbitDB adapters run only if their (optional) packages are
  installed and are otherwise skipped. See `bench/README.md`.

- Optional multi-writer (CRDT) logs (`@perqz/mesh-db`): a conflict-free variant for datasets several devices or
  people write to at once (a shared cart, a collaborative list). It is additive — the single-writer log is
  unchanged and stays the default. The set of writers is fixed in the genesis, each writer keeps its own
  tamper-evident hash-chain, all writers seal with the same key (the relay still holds only ciphertext), and the
  merged state is a last-writer-wins register resolved by the deterministic stamp `(ts, writer, seq)`, so every
  replica converges to the same state regardless of the order entries arrive in. New `MultiLogGenesis`,
  `createMultiLog`, `MultiLogWriter`, `MultiLogReplica` (per-writer fork detection), `materializeMulti`,
  `checkMultiEntry`. (Borrowed from GunDB's and OrbitDB's CRDT merge; kept opt-in so the single-writer total order
  and strong tamper-evidence remain the default.)

- Log snapshots and compaction (`@perqz/mesh-db`): `createSnapshot` / `MeshDatabase.snapshot()` seal the
  materialized state at a point in the chain into a writer-signed, anchored `LogSnapshot`, so a replica or reader
  can rebuild with `materializeFrom(genesis, snapshot, laterEntries)` instead of replaying from genesis — the fix
  for very long logs. `compact(entries, snapshot)` splits entries into the ones that can be dropped and the ones
  to keep. The state stays sealed (replicas still hold only ciphertext) and the snapshot is anchored to the id of
  the entry at its seq, so it cannot be grafted onto another chain. (Borrowed from OrbitDB's snapshots.)

- Offline write outbox (`@perqz/mesh-db`): `Outbox` buffers log appends and pushes them to replicas in order;
  when the push fails (offline) they stay queued and go out on the next `flush()`. An optional `OutboxStore`
  persists the queue so writes made offline survive a restart. Re-pushing is safe because `AppendEntries` is
  idempotent. Wire it to `MeshDatabase` via `onEntry`. (Borrowed from GunDB's offline-first sync.)

- Real-time log subscriptions (`@perqz/mesh-wire`): a `Subscribe` method streams a log's entries — the first
  reply catches up from `since`, then the node pushes each new batch as the log grows, so clients get live
  updates instead of polling `GetEntries`. `RpcClient.subscribe(...)` returns a handle with `close()`;
  `serveChannel` takes an optional subscribe handler. Needs a bidirectional transport (WebSocket/TCP/WebRTC/
  Janus/MQTT), not plain HTTP. (Borrowed from GunDB `.on()` / OrbitDB live updates.)

- MQTT transport (`@perqz/mesh-wire`): mesh frames relayed through an MQTT broker, for devices that cannot run
  a server or hold a direct link but can keep one outbound broker connection (IoT, constrained hardware). Each
  participant subscribes to its own inbox topic under `perqz-mesh/v1/<room>` and publishes frames to another's;
  frames are fragmented for brokers with message-size limits, carry their own ed25519 signatures, and sealed
  blocks stay ciphertext, so the broker is untrusted (like the Janus relay). New `MqttRoom`, `connectMqtt`
  (optional `mqtt` package), `mqttPresenceTopic`; `MeshNode` option `mqtt`; CLI `--mqtt <broker-url>
  [--mqtt-room <name>]`. TypeScript only for now.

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
