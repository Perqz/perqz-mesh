// Perqz Mesh adapter for the microbenchmark.
//
// Topology: two in-process nodes connected over loopback WebSocket. The writer owns a single-writer encrypted
// log and pushes each entry to the mesh; the reader fetches and materializes the log from the OTHER node, so a
// "remote read" really crosses a node boundary. Bytes-on-wire is measured as the canonical application bytes of
// every entry pushed (the fair cross-library proxy — the payload, not transport framing). The offline axis uses
// the library's own Outbox to buffer writes while disconnected, then replays them on reconnect.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalBytes,
  createLog,
  generateIdentity,
  materialize,
  MeshClient,
  MeshDatabase,
  MeshNode,
  Outbox,
} from "@perqz/mesh";

export const meta = {
  name: "perqz-mesh",
  capabilities: {
    encryptedAtRest: true,
    untrustedRelay: true,
    signedEntries: true,
    forkDetection: true,
    singleWriter: true,
    multiWriter: true, // optional CRDT variant
    snapshots: true,
    offlineOutbox: true,
    liveSubscriptions: true,
  },
};

export async function create() {
  const me = generateIdentity();
  const dirs = [];
  const nodes = [];
  for (let i = 0; i < 2; i++) {
    const dataDir = await mkdtemp(join(tmpdir(), "perqz-mesh-bench-"));
    dirs.push(dataDir);
    const node = new MeshNode({ dataDir, identity: generateIdentity(), publishers: [me.publicKey] });
    await node.start();
    nodes.push(node);
  }

  // The writer pushes to the mesh with a replication factor of 2 (both nodes hold every entry); the reader
  // fetches from node 1 only, over its own connection — a real client/server read across a node boundary.
  const writeClient = new MeshClient({ peers: nodes.map((n) => n.url), identity: me, replication: 2 });
  const readClient = new MeshClient({ peers: [nodes[1].url], identity: me, replication: 1 });

  const log = createLog(me, "bench");
  await writeClient.registerLog(log.genesis);

  let bytes = 0;
  const db = new MeshDatabase({
    identity: me,
    genesis: log.genesis,
    key: log.key,
    onEntry: async (e) => {
      bytes += canonicalBytes(e).length;
      await writeClient.pushEntries(log.logId, [e]);
    },
  });

  return {
    async put(k, v) {
      await db.put("bench", k, v);
    },
    async get(k) {
      const state = materialize(log.genesis, await readClient.fetchLog(log.genesis), log.key);
      return state.get("bench")?.get(k);
    },
    bytes() {
      return bytes;
    },

    // Cold start: a brand-new reader with no cached state fetches and materializes the whole log.
    async coldStart() {
      const fresh = new MeshClient({ peers: [nodes[1].url], identity: me, replication: 2 });
      const state = materialize(log.genesis, await fresh.fetchLog(log.genesis), log.key);
      return state.get("bench")?.size ?? 0;
    },

    // Offline / reconnect: writes buffer in an Outbox while the link is "down", then replay on reconnect.
    async offlineConverge(ops) {
      let online = false;
      const outbox = new Outbox(async (entries) => {
        if (!online) throw new Error("offline");
        await writeClient.pushEntries(log.logId, entries);
      });
      const offlineDb = new MeshDatabase({
        identity: me,
        genesis: log.genesis,
        key: log.key,
        entries: await writeClient.fetchLog(log.genesis),
        onEntry: (e) => outbox.add(e),
      });
      for (let i = 0; i < ops; i++) await offlineDb.put("bench", `offline-${i}`, { i });
      online = true;
      const t0 = performance.now();
      await outbox.flush();
      // Poll the reader until the last offline write is visible (replication to its node settles quickly).
      let converged = false;
      for (let tries = 0; tries < 200 && !converged; tries++) {
        const state = materialize(log.genesis, await readClient.fetchLog(log.genesis), log.key);
        converged = state.get("bench")?.get(`offline-${ops - 1}`) !== undefined;
      }
      return { ms: performance.now() - t0, converged };
    },

    async close() {
      await Promise.all(nodes.map((n) => n.stop()));
      await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }).catch(() => {})));
    },
  };
}
