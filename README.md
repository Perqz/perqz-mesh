# Perqz Mesh

An open protocol and set of libraries for running storage, compute and database replicas across many machines.
One wire protocol ([spec](spec/PROTOCOL.md), [protobuf schema](proto/perqz/mesh/v1/mesh.proto), shared
[test vectors](spec/vectors.json)) over HTTP, TCP, WebSocket, WebRTC data channels, Janus and MQTT, with native
libraries for TypeScript/JavaScript (Node and browser), Python, Go, Rust, Java/Kotlin, C#/.NET and Swift. Any other language can join through the protobuf schema
and the HTTP API.

| Language                | Package                                     | Status                                                                    |
| ----------------------- | ------------------------------------------- | ------------------------------------------------------------------------- |
| TypeScript / JavaScript | `@perqz/mesh` (npm)                         | Reference: node, client, CLI, every transport                            |
| Browser (Web Crypto)    | `@perqz/mesh-web` (npm)                      | Core, files, proofs, logs, protobuf frames; fetch + WebSocket clients    |
| Python 3.9+             | `perqz-mesh` (PyPI)                          | Core, files, proofs, logs, protobuf frames; HTTP and TCP clients         |
| Go 1.21+                | `github.com/Perqz/perqz-mesh/go`        | Core, files, proofs, logs, protobuf frames; HTTP and TCP clients         |
| Rust 1.70+              | `perqz-mesh` (crate, `rust/`)                | Core, files, proofs, logs, protobuf frames; HTTP and TCP clients         |
| Java 17+ / Kotlin       | `in.perqz:perqz-mesh` (`java/`)              | Same; no dependencies; Android API 33+                                   |
| C# / .NET 8             | `Perqz.Mesh` (NuGet, `csharp/`)              | Same; BouncyCastle for Ed25519; ASP.NET, MAUI, console                   |
| Swift 5.9+              | `PerqzMesh` (SwiftPM, repo URL)              | Same; iOS, macOS, tvOS, watchOS, Linux                                   |
| Any language            | `proto/perqz/mesh/v1/mesh.proto` + HTTP API  | Generate code with protoc/buf; check yourself against `spec/vectors.json` |

| Transport                 | How                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------- |
| HTTP                      | JSON + raw blocks, signed headers (`/v1/...`)                                           |
| TCP                       | protobuf `Frame`s with a varint length prefix (`--tcp-port`)                           |
| WebSocket                 | `/v1/ws`, subprotocol `perqz-mesh.v1`, one binary message per frame                     |
| WebRTC data channel       | `POST /v1/webrtc` signalling; works from browsers and from Node with `node-datachannel` |
| Janus (textroom)          | nodes and clients join a Janus room and relay frames through it (`--janus`)            |
| MQTT                      | broker relay: each participant has an inbox topic; frames published to it (`--mqtt`)   |
| gRPC                      | `service Mesh` in the schema; optional for implementations                             |

- **Storage:** files are split into chunks addressed by their SHA-256 hash, written to several nodes, and checked
  on every read. Encrypt them before they leave your machine and nodes only ever hold ciphertext. Spot-check
  that a node still holds a block without downloading it.
- **Compute (`pm-wasm-1` & `pm-accel-1`):** WebAssembly jobs (`@perqz/mesh-compute`) run in a sandbox with
  no access to files, network or clock, with time and memory limits. Hardware-accelerated jobs
  (`@perqz/mesh-accelerate`, `pm-accel-1`) let nodes advertise signed GPU/NPU/TPU/FPGA capabilities, match
  renter requirements, isolate containers (`DockerAccelRunner`, `--network=none --read-only`), and seal
  payloads with hybrid `X25519 + ML-KEM-768` + AES-256-GCM. Every node signs its result; you accept an
  output only when enough independent nodes agree. Deterministic generative work fits `pm-wasm-1` —
  [`examples/p2p-video/`](examples/p2p-video/) generates a short **video** on mesh CPU compute, one
  `pm-wasm-1` job per frame, each frame accepted only by node agreement, no GPU.
- **Databases:** each database is a change log with one writer. Entries are encrypted, signed and hash-chained,
  so replica nodes can store, check and serve them but cannot read, change, reorder or forge them. A lost
  writer copy is rebuilt from the replicas.

Status: **0.2, early.** The formats are versioned (`pm1` content IDs, `pm-wasm-1` and `pm-accel-1` jobs,
`pm-hybrid-kem:1`, `pm-log` v1) and may change before 1.0. Nodes find each other through a list you give
them; see [Roadmap](#roadmap).

## Install

```sh
npm install @perqz/mesh          # everything
npm install -g @perqz/mesh-node  # the perqz-mesh command
npm install @perqz/mesh-web       # browser build (Web Crypto, fetch, WebSocket)
```

Or pick parts: `@perqz/mesh-core`, `@perqz/mesh-storage`, `@perqz/mesh-compute`, `@perqz/mesh-accelerate`,
`@perqz/mesh-db`, `@perqz/mesh-wire` (protobuf frames and transports), `@perqz/mesh-node`. Node.js 20 or later.

```sh
pip install perqz-mesh                          # Python
go get github.com/Perqz/perqz-mesh/go      # Go
```

Straight from GitHub, before the registry releases:

```text
Rust    Cargo.toml:  perqz-mesh = { git = "https://github.com/Perqz/perqz-mesh" }
Swift   Package.swift: .package(url: "https://github.com/Perqz/perqz-mesh.git", branch: "main")
Java    JitPack repo https://jitpack.io, dependency com.github.Perqz:perqz-mesh:main-SNAPSHOT
C#      reference csharp/src/PerqzMesh/PerqzMesh.csproj (NuGet package Perqz.Mesh after the first release)
Python  pip install "git+https://github.com/Perqz/perqz-mesh#subdirectory=python"
```

## Try it in two minutes

```sh
perqz-mesh id                                   # creates ~/.perqz-mesh/identity.json, prints your public key
perqz-mesh node --port 4801 --data ./n1 --publisher <your public key> --compute
perqz-mesh node --port 4802 --data ./n2 --publisher <your public key> --compute --peer http://127.0.0.1:4801 \
  --discover --replicate   # second terminal: finds other nodes and keeps copies as nodes come and go

perqz-mesh put photo.jpg --encrypt --peer http://127.0.0.1:4801 --peer http://127.0.0.1:4802
#  -> { "root": "pm1...", "key": "..." }
perqz-mesh get pm1... --key ... -o copy.jpg --peer http://127.0.0.1:4802

perqz-mesh run module.wasm input.txt --nodes 2 --quorum 2 --peer http://127.0.0.1:4801 --peer http://127.0.0.1:4802
```

A node accepts writes only from the public keys you list with `--publisher` (and from itself). Anyone can read
blocks by ID and ask for storage proofs. `--open` accepts writes from anyone; use it only on a private network.

## Use it from code

```ts
import { MeshClient, randomKey, createLog, MeshDatabase, uppercaseModule } from "@perqz/mesh";
import { generateIdentity } from "@perqz/mesh";

const me = generateIdentity();
const mesh = new MeshClient({ peers: ["http://127.0.0.1:4801", "http://127.0.0.1:4802"], identity: me, replication: 2 });

// Storage
const key = randomKey();
const { root } = await mesh.addFile(new TextEncoder().encode("hello"), { key });
const back = await mesh.readFile(root, { key });

// Compute: store the module and input, run on 3 nodes, accept when 2 agree
const module = (await mesh.putBlock(uppercaseModule())).cid;
const input = (await mesh.putBlock(new TextEncoder().encode("hi"))).cid;
const { output } = await mesh.runJob({ v: 1, abi: "pm-wasm-1", module, input }, { nodes: 3, quorum: 2 });

// Database: encrypted log replicated to every node
const log = createLog(me, "orders");
await mesh.registerLog(log.genesis);
const db = new MeshDatabase({ identity: me, genesis: log.genesis, key: log.key,
  onEntry: async (e) => { await mesh.pushEntries(log.logId, [e]); } });
await db.put("orders", "o1", { total: 562, status: "placed" });
const entries = await mesh.fetchLog(log.genesis); // recovery from replicas
```

See [examples/quickstart.mjs](examples/quickstart.mjs) for a runnable version that starts its own nodes, and
[examples/p2p-video/](examples/p2p-video/) for procedural video generated across node identities with quorum
agreement (no GPU).

## How it works

| Part     | Format                                                                                         | Who can do what                                                                         |
| -------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Block    | Bytes up to 1 MiB; ID `pm1` + base32(SHA-256)                                                   | Anyone can read and verify; only allowed publishers can store                          |
| File     | Manifest block listing chunk IDs; chunks optionally AES-256-GCM sealed                           | Nodes see sizes and IDs, never content when sealed                                      |
| Proof    | Challenge `{cid, nonce}` answered with SHA-256(nonce, block)                                    | Only a node holding the block can answer; challenges can be prepared in advance       |
| Job      | `pm-wasm-1`: module exports `memory` (with a declared maximum) and `run(len) -> len`, no imports | Nodes run it in a worker thread with limits and sign `{job, output}`                   |
| Database | Genesis names the writer's key; entries are sealed, signed, chained by hash                      | Only the writer appends; replicas verify and serve; only key holders read             |
| Requests | Writes carry an ed25519 signature over method, path, time and body hash                         | Nodes check it against their publisher list; signatures expire after 5 minutes        |

### What it does not do (yet)

- **Not every transport is in every language yet.** Python, Go, Rust, Java, C# and Swift speak HTTP and TCP frames;
  WebSocket, WebRTC, Janus and MQTT are in the TypeScript library (browsers included through the standard WebSocket
  and RTCDataChannel adapters, and the separate `@perqz/mesh-web` Web Crypto build). The Janus and MQTT adapters are
  tested against in-process stand-ins, not yet a real Janus server or MQTT broker.
- **Gossip discovery, not yet a routed DHT.** With `--discover`, nodes announce themselves to their peers and
  learn theirs (`POST`/`GET /v1/peers`), so the overlay stays connected as nodes come and go. There is no
  routed lookup (Kademlia) yet, so very large meshes still want seed/bootstrap nodes.
- **Live databases are not peer-to-peer.** There is one writer per database, run by you or an operator you trust;
  other nodes keep encrypted copies. This is deliberate: business and personal data needs a known party
  responsible for it.
- **Results are checked by agreement, not by proof.** A quorum of colluding nodes could agree on a wrong output;
  choose nodes from different operators, or use `trusted` keys.
- **No payments or incentives** in the library.
- **No log compaction or snapshots** yet; very long logs replay from the start.

## Roadmap

1. A routed DHT (Kademlia over the existing HTTP API) on top of the gossip membership, for very large meshes.
2. Storage deals: nodes commit to holding blocks for a period, checked by scheduled proofs.
3. Multiple readers with per-reader keys. (Log snapshots and compaction, and optional multi-writer CRDT logs,
   are now in `@perqz/mesh-db` — see the changelog.)
4. Gateway mode (serve files over HTTPS from the mesh) and WebRTC/Janus in the browser build.
5. A PHP library; WebSocket and WebRTC in the non-TypeScript libraries; publishing to crates.io, Maven Central
   and NuGet.
6. More job runtimes (WASI with no host access, GPU jobs) with known-answer checks.

## How it compares

A capability matrix and runnable microbenchmarks against GunDB and OrbitDB live in [`bench/`](bench/README.md).
Mesh borrows offline-first sync and live subscriptions from GunDB, and snapshots and CRDT merge from OrbitDB,
while keeping the relay **untrusted** — every entry is sealed, so a node stores and serves logs it can never read.

## Security

See [SECURITY.md](SECURITY.md) for the threat model and how to report a vulnerability.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
