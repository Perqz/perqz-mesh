// Starts three local nodes, then stores an encrypted file, runs a checked job and replicates a database.
// Run after `npm run build`:  node examples/quickstart.mjs
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createLog,
  generateIdentity,
  materialize,
  MeshClient,
  MeshDatabase,
  MeshNode,
  randomKey,
  uppercaseModule,
} from "@perqz/mesh";

const me = generateIdentity();
const nodes = [];
for (let i = 0; i < 3; i++) {
  const node = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "perqz-mesh-")),
    identity: generateIdentity(),
    publishers: [me.publicKey],
    compute: true,
  });
  await node.start();
  nodes.push(node);
}
// Introduce the nodes to each other so a compute node can fetch job inputs it does not hold.
for (const a of nodes) for (const b of nodes) if (a !== b) a.addPeer(b.url);

const mesh = new MeshClient({ peers: nodes.map((n) => n.url), identity: me, replication: 2 });
const text = (s) => new TextEncoder().encode(s);

const key = randomKey();
const { root } = await mesh.addFile(text("a file only I can read"), { key });
console.log("stored", root, "->", new TextDecoder().decode(await mesh.readFile(root, { key })));

const module = (await mesh.putBlock(uppercaseModule())).cid;
const input = (await mesh.putBlock(text("checked by three nodes"))).cid;
const job = await mesh.runJob({ v: 1, abi: "pm-wasm-1", module, input }, { nodes: 3, quorum: 2 });
console.log("job output", new TextDecoder().decode(await mesh.getBlock(job.output)), `(agreed by ${job.signers.length})`);

const log = createLog(me, "orders");
await mesh.registerLog(log.genesis);
const db = new MeshDatabase({
  identity: me,
  genesis: log.genesis,
  key: log.key,
  onEntry: async (e) => void (await mesh.pushEntries(log.logId, [e])),
});
await db.put("orders", "o1", { total: 562, status: "placed" });
await db.put("orders", "o1", { total: 562, status: "accepted" });
const recovered = materialize(log.genesis, await mesh.fetchLog(log.genesis), log.key);
console.log("recovered order", recovered.get("orders").get("o1"));

await Promise.all(nodes.map((n) => n.stop()));
