# Perqz Mesh

An open library for running storage, compute and database replicas across many machines, written in TypeScript
for Node.js, with no runtime dependencies beyond Node itself.

- **Storage:** files are split into chunks addressed by their SHA-256 hash, written to several nodes, and checked
  on every read. Encrypt them before they leave your machine and nodes only ever hold ciphertext. Spot-check
  that a node still holds a block without downloading it.
- **Compute:** WebAssembly jobs run in a sandbox with no access to files, network or clock, with time and memory
  limits. Every node signs its result; you accept an output only when enough independent nodes agree.
- **Databases:** each database is a change log with one writer. Entries are encrypted, signed and hash-chained,
  so replica nodes can store, check and serve them but cannot read, change, reorder or forge them. A lost
  writer copy is rebuilt from the replicas.

Status: **0.1, early.** The formats are versioned (`pm1` content IDs, `pm-wasm-1` jobs, `pm-log` v1) and may
change before 1.0. Nodes find each other through a list you give them; see [Roadmap](#roadmap).

## Install

```sh
npm install @perqz/mesh          # everything
npm install -g @perqz/mesh-node  # the perqz-mesh command
```

Or pick parts: `@perqz/mesh-core`, `@perqz/mesh-storage`, `@perqz/mesh-compute`, `@perqz/mesh-db`,
`@perqz/mesh-node`. Node.js 20 or later.

## Try it in two minutes

```sh
perqz-mesh id                                   # creates ~/.perqz-mesh/identity.json, prints your public key
perqz-mesh node --port 4801 --data ./n1 --publisher <your public key> --compute
perqz-mesh node --port 4802 --data ./n2 --publisher <your public key> --compute   # second terminal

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

See [examples/quickstart.mjs](examples/quickstart.mjs) for a runnable version that starts its own nodes.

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

- **No automatic peer discovery or DHT.** Nodes know each other from `--peer` lists and `/v1/peers`.
- **Live databases are not peer-to-peer.** There is one writer per database, run by you or an operator you trust;
  other nodes keep encrypted copies. This is deliberate: business and personal data needs a known party
  responsible for it.
- **Results are checked by agreement, not by proof.** A quorum of colluding nodes could agree on a wrong output;
  choose nodes from different operators, or use `trusted` keys.
- **No payments or incentives** in the library.
- **No log compaction or snapshots** yet; very long logs replay from the start.

## Roadmap

1. Peer discovery (a DHT over the existing HTTP API) and automatic re-replication when nodes drop out.
2. Storage deals: nodes commit to holding blocks for a period, checked by scheduled proofs.
3. Log snapshots and compaction; multiple readers with per-reader keys.
4. Browser client and gateway mode (serve files over HTTPS from the mesh).
5. More job runtimes (WASI with no host access, GPU jobs) with known-answer checks.

## Security

See [SECURITY.md](SECURITY.md) for the threat model and how to report a vulnerability.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
