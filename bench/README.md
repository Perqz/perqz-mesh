# Perqz Mesh vs GunDB vs OrbitDB

Perqz Mesh borrows its best ideas from two well-known decentralized databases and goes further on the axis it
was built for: **the relay is untrusted.** This directory holds a capability matrix and a runnable microbenchmark
so the comparison is checkable, not just claimed.

GunDB and OrbitDB are excellent at what they do. The point here is not that Mesh is "faster" — it is that Mesh
keeps the data **sealed end-to-end** while still giving you the real-time, offline-first and multi-writer
behaviours those libraries are known for.

## Capability matrix

| Capability | Perqz Mesh | GunDB | OrbitDB |
|---|:--:|:--:|:--:|
| **Encrypted at rest / in transit** (relay cannot read the data) | ✅ every entry sealed (AES-256-GCM) | ❌ plaintext graph (SEA is opt-in, per-field) | ❌ entries signed, not encrypted |
| **Untrusted relay / storage node** | ✅ by design | ❌ relay sees the graph | ❌ replicators read the log |
| **Signed, tamper-evident entries** | ✅ ed25519 per entry | ⚠️ only with SEA | ✅ Merkle-DAG + identity signatures |
| **Fork / equivocation detection** | ✅ writer signing two entries for one seq is caught | ❌ | ✅ via DAG hashes |
| **Single-writer total order** (strongest consistency) | ✅ default | ❌ | ❌ |
| **Multi-writer CRDT** (concurrent writers) | ✅ opt-in variant | ✅ core model | ✅ core model |
| **Log snapshots / compaction** | ✅ `createSnapshot` + `materializeFrom` | ❌ | ✅ snapshots |
| **Offline writes replay on reconnect** | ✅ `Outbox` | ✅ | ✅ |
| **Live subscriptions** (push on change) | ✅ `subscribe` (WS/TCP/WebRTC/Janus/MQTT) | ✅ `.on()` | ✅ `update` events |
| **Transports** | HTTP, TCP, WebSocket, WebRTC, Janus, MQTT | WebSocket relay | libp2p |
| **Runtimes** | Node + browser + Rust/Go/Python/Java/C#/Swift | Node + browser | Node + browser |

The single-writer log is Mesh's default because it gives a total order and the strongest tamper-evidence. The
multi-writer CRDT variant is **additive** — reach for it only when you genuinely need concurrent writers, and you
keep the sealed-relay model either way.

### What Mesh borrowed

- **From GunDB:** offline-first sync (writes buffer and replay — our `Outbox`) and live subscriptions (our
  `subscribe`, like `.on()`).
- **From OrbitDB:** log snapshots so a replica rebuilds from a checkpoint instead of replaying from genesis, and
  the per-writer-chain CRDT merge for the multi-writer variant.
- **Mesh's own axis:** the relay/storage node is untrusted. Every entry is sealed with a key only the owner and
  its readers hold, so a node can store, check, replicate and serve a log it can never read. Neither GunDB's
  default graph nor OrbitDB's log give you that.

## Microbenchmark

`run.mjs` measures five axes against any adapter that is installed:

| Axis | What it measures |
|---|---|
| **Write → remote-read latency** (p50 / p95) | write on one client, read it back from a *different* node |
| **Throughput** | local write ops per second |
| **Bytes per op** | application bytes put on the wire per write (where the adapter can report it) |
| **Cold-start sync** | a fresh reader fetches and materializes the whole dataset from scratch |
| **Offline → reconnect convergence** | writes made offline, then replayed on reconnect until the reader converges |

### Running it

```bash
# From the repo root — build the workspace first so @perqz/mesh resolves:
npm install && npm run build

# Perqz Mesh always runs (it is this repo):
node bench/run.mjs mesh

# To also benchmark GunDB and OrbitDB, install them (they are optional deps):
cd bench && npm install && cd ..
node bench/run.mjs
```

If `gun` or `@orbitdb/core` / `helia` are not installed, those adapters are **skipped**, not failed — the
capability matrix above is the primary comparison, and the numbers are indicative of one machine, not a
leaderboard. Results also land in `bench/results.json`.

### Reference numbers (Perqz Mesh)

Two in-process nodes over loopback WebSocket, one machine (Node 20, Windows). Your numbers will differ; these
exist so a regression is visible.

| Axis | Perqz Mesh |
|---|---|
| Write → remote-read latency (p50) | ~17 ms |
| Write → remote-read latency (p95) | ~22 ms |
| Throughput | ~235 ops/sec (each write replicated to 2 nodes) |
| Bytes per op | ~417 B (sealed, signed entry) |
| Cold-start sync (~1,050 entries) | ~367 ms (fetch + verify chain + decrypt) |
| Offline → reconnect (100 writes) | ~453 ms, converged ✓ |

Cold-start is `O(n)` in the log length because it replays and verifies the whole chain — which is exactly what
**log snapshots** (see the root `CHANGELOG`) are for: start from a sealed checkpoint and replay only the tail.

### Adapter contract

Each `adapters/<name>.mjs` exports `meta` (name + capabilities) and an async `create()` returning:

```js
{
  put(key, value),      // write on the writer handle
  get(key),             // read from the remote reader handle
  bytes(),              // cumulative app bytes on the wire, or null
  coldStart(),          // a fresh reader syncs the whole dataset (optional)
  offlineConverge(ops), // { ms, converged } after replaying `ops` offline writes (optional)
  close(),
}
```

`create()` throws `skip: …` when its library is not installed, and the runner reports it as skipped. Add a new
database by dropping another adapter into `adapters/` and listing it in `ADAPTERS` in `run.mjs`.
