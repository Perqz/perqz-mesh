// OrbitDB adapter. Dynamic-imports `@orbitdb/core` + `helia`; if they are not installed the runner skips this
// adapter (run `npm install` inside bench/ to enable it). OrbitDB is a CRDT key-value store on an IPFS/Helia
// Merkle-DAG log, signed by each identity. Full two-peer replication needs a libp2p transport wired between two
// Helia nodes; that wiring is environment-specific, so this adapter measures the LOCAL axes (write, throughput,
// cold-start by reopening the store) and reports the remote-read and offline axes as n/a. The capability matrix
// in the README is what to compare OrbitDB on; the numbers here are the local-path reference.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const meta = {
  name: "orbit-db",
  capabilities: {
    encryptedAtRest: false, // entries are signed, not encrypted
    untrustedRelay: false, // replicators read the log
    signedEntries: true,
    forkDetection: true, // via the Merkle-DAG hashes
    singleWriter: false,
    multiWriter: true,
    snapshots: true,
    offlineOutbox: true,
    liveSubscriptions: true, // "update" events
  },
};

export async function create() {
  let createOrbitDB, createHelia;
  try {
    ({ createOrbitDB } = await import("@orbitdb/core"));
    ({ createHelia } = await import("helia"));
  } catch {
    throw new Error("skip: @orbitdb/core / helia are not installed");
  }

  const dir = await mkdtemp(join(tmpdir(), "orbitdb-bench-"));
  const ipfs = await createHelia();
  const orbit = await createOrbitDB({ ipfs, directory: dir });
  let db = await orbit.open("bench", { type: "keyvalue" });
  const address = db.address;

  return {
    async put(k, v) {
      await db.set(k, v);
    },
    async get(k) {
      return db.get(k);
    },
    bytes() {
      return null;
    },
    async coldStart() {
      await db.close();
      db = await orbit.open(address, { type: "keyvalue" });
      return (await db.all()).length;
    },
    offlineConverge: null, // needs two libp2p-connected Helia nodes; out of scope for this harness
    async close() {
      await db.close();
      await orbit.stop();
      await ipfs.stop();
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}
