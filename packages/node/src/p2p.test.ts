import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateIdentity, type Identity, randomKey } from "@perqz/mesh-core";
import { MeshClient, MeshNode, announce } from "./index.js";

const publisher = generateIdentity();
const nodes: MeshNode[] = [];

async function startNode(opts: { identity?: Identity; peers?: string[]; publishers?: string[] | "any"; discovery?: boolean; replication?: { factor?: number } } = {}) {
  const node = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "pm-p2p-")),
    identity: opts.identity ?? generateIdentity(),
    publishers: opts.publishers ?? "any",
    peers: opts.peers,
    discovery: opts.discovery,
    replication: opts.replication,
  } as never);
  await node.start();
  nodes.push(node);
  return node;
}
after(async () => {
  await Promise.all(nodes.map((n) => n.stop()));
});

test("gossip discovery connects the overlay transitively and mutually", async () => {
  // Seed a chain A -> B -> C. After gossip rounds, every node should know every other.
  const a = await startNode({ discovery: true });
  const b = await startNode({ discovery: true, peers: [a.url] });
  const c = await startNode({ discovery: true, peers: [b.url] });

  for (let i = 0; i < 4; i++) await Promise.all([a.maintain(), b.maintain(), c.maintain()]);

  const know = (n: MeshNode) => new Set((n as unknown as { peers: Set<string> }).peers);
  for (const [n, others] of [[a, [b, c]], [b, [a, c]], [c, [a, b]]] as const) {
    for (const o of others) assert.ok(know(n).has(o.url), `${n.url} should know ${o.url}`);
  }
});

test("announcements are refused when discovery is off (and announce() treats that 404 as a no-op)", async () => {
  const off = await startNode();
  const res = await fetch(off.url + "/v1/peers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "http://127.0.0.1:1" }),
  });
  assert.equal(res.status, 404);
  assert.equal((off as unknown as { peers: Set<string> }).peers.has("http://127.0.0.1:1"), false);
  await assert.doesNotReject(() => announce(off.url, "http://127.0.0.1:1")); // no-op, not an error
});

test("a block re-replicates to a new node after a holder drops out", async () => {
  // Three nodes, all publishers, discovery + replication(factor 2) on, fully meshed.
  const a = await startNode({ discovery: true, replication: { factor: 2 } });
  const b = await startNode({ discovery: true, replication: { factor: 2 }, peers: [a.url] });
  const c = await startNode({ discovery: true, replication: { factor: 2 }, peers: [a.url, b.url] });
  for (let i = 0; i < 4; i++) await Promise.all([a.maintain(), b.maintain(), c.maintain()]);

  // Store one block on exactly two nodes (a and b), not c.
  const data = randomKey(); // 32 random bytes as a tiny block
  const put = new MeshClient({ peers: [a.url, b.url], identity: publisher, replication: 2 });
  const { cid } = await put.putBlock(data);
  assert.ok(await a.blocks.has(cid));
  assert.ok(await b.blocks.has(cid));
  assert.equal(await c.blocks.has(cid), false);

  // A node drops out. Whichever of the two holders survives is now primary and must heal to factor 2.
  await b.stop();
  // Give the survivors fresh peer ids (b is gone); run sweeps until the block is on two live nodes again.
  let healed = false;
  for (let i = 0; i < 6 && !healed; i++) {
    await Promise.all([a.maintain(), c.maintain()]);
    healed = (await a.blocks.has(cid)) && (await c.blocks.has(cid));
  }
  assert.ok(healed, "block should be re-replicated onto the surviving pair (a + c)");
});

test("logs re-replicate to peers that did not have them", async () => {
  const a = await startNode({ discovery: true, replication: { factor: 3 } });
  const b = await startNode({ discovery: true, replication: { factor: 3 }, peers: [a.url] });
  for (let i = 0; i < 3; i++) await Promise.all([a.maintain(), b.maintain()]);

  // Register a log and append entries on A only.
  const { createLog, LogWriter, logIdOf } = await import("@perqz/mesh-db");
  const { genesis, key } = createLog(publisher, "p2p");
  const id = logIdOf(genesis);
  await a.registerLog(genesis, publisher.publicKey);
  const w = new LogWriter(publisher, genesis, key);
  await a.appendEntries(id, [w.append([{ t: "k", k: "a", v: 1 }]), w.append([{ t: "k", k: "b", v: 2 }])]);
  assert.equal(await b.logs.get(id), null);

  for (let i = 0; i < 3; i++) await a.maintain();
  const onB = await b.logs.get(id);
  assert.ok(onB, "B should have received the log");
  assert.equal(onB!.entries.length, 2);
});
