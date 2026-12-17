import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateIdentity, type Identity, MeshError, randomKey, utf8 } from "@perqz/mesh-core";
import { prepareChallenges } from "@perqz/mesh-storage";
import { uppercaseModule } from "@perqz/mesh-compute";
import { type AcceleratorCapability, type AccelJobSpec, type AccelRunner } from "@perqz/mesh-accelerate";
import { createLog, logIdOf, materialize, MeshDatabase } from "@perqz/mesh-db";
import { MeshClient, MeshNode, signRequest, verifyRequest } from "./index.js";

const publisher = generateIdentity();
const nodes: MeshNode[] = [];

async function startNode(opts: { compute?: boolean; publishers?: string[] | "any"; identity?: Identity; peers?: string[] } = {}) {
  const node = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "pm-node-")),
    identity: opts.identity ?? generateIdentity(),
    publishers: opts.publishers ?? [publisher.publicKey],
    compute: opts.compute,
    peers: opts.peers,
  });
  await node.start();
  nodes.push(node);
  return node;
}
after(async () => {
  await Promise.all(nodes.map((n) => n.stop()));
});

test("request signatures", () => {
  const h = signRequest(publisher, "PUT", "/v1/blocks", utf8("x"));
  assert.equal(verifyRequest(h, "PUT", "/v1/blocks", utf8("x")), publisher.publicKey);
  assert.equal(verifyRequest(h, "PUT", "/v1/blocks", utf8("y")), null);
  assert.equal(verifyRequest(h, "PUT", "/v1/other", utf8("x")), null);
  assert.equal(verifyRequest(h, "PUT", "/v1/blocks", utf8("x"), Date.now() + 10 * 60_000), null);
});

test("files replicate across nodes and survive a node going away", async () => {
  const [a, b, c] = [await startNode(), await startNode(), await startNode()];
  const client = new MeshClient({ peers: [a.url, b.url, c.url], identity: publisher, replication: 2 });
  const data = new Uint8Array(700_000).map((_, i) => i & 255);
  const key = randomKey();
  const added = await client.addFile(data, { key, chunkSize: 256 * 1024 });
  assert.equal(added.blocks.length, 4);
  assert.ok(await b.blocks.has(added.root));
  assert.equal(await c.blocks.has(added.root), false, "replication 2 writes to two nodes");

  await a.stop();
  const reader = new MeshClient({ peers: [a.url, c.url, b.url] });
  assert.deepEqual(await reader.readFile(added.root, { key }), data);

  const block = (await b.blocks.get(added.root))!;
  const [ch] = prepareChallenges(added.root, block, 1);
  assert.equal(await reader.checkStorage(b.url, ch!), true);
  assert.equal(await reader.checkStorage(c.url, ch!), false);
});

test("nodes refuse writes from unknown or unsigned callers", async () => {
  const n = await startNode();
  const stranger = new MeshClient({ peers: [n.url], identity: generateIdentity() });
  await assert.rejects(stranger.putBlock(utf8("spam")), (e: MeshError) => e.code === "store_failed" && /403/.test(e.message));
  const anon = await fetch(`${n.url}/v1/blocks`, { method: "PUT", body: utf8("spam") });
  assert.equal(anon.status, 401);
  assert.equal((await fetch(`${n.url}/v1/blocks/pm1bad`)).status, 400);
});

test("a job runs on three nodes and is accepted by quorum", async () => {
  const store = await startNode();
  const workers = [
    await startNode({ compute: true, peers: [store.url] }),
    await startNode({ compute: true, peers: [store.url] }),
    await startNode({ compute: true, peers: [store.url] }),
  ];
  const client = new MeshClient({ peers: [store.url], identity: publisher, replication: 1 });
  const module = (await client.putBlock(uppercaseModule())).cid;
  const input = (await client.putBlock(utf8("decentralize in layers"))).cid;
  const runner = new MeshClient({ peers: workers.map((w) => w.url), identity: publisher });
  const r = await runner.runJob({ v: 1, abi: "pm-wasm-1", module, input }, { nodes: 3, quorum: 2 });
  assert.equal(r.signers.length, 3);
  assert.equal(Buffer.from((await runner.getBlock(r.output))!).toString(), "DECENTRALIZE IN LAYERS");
  await assert.rejects(
    new MeshClient({ peers: [store.url], identity: publisher }).runJob({ v: 1, abi: "pm-wasm-1", module, input }, { nodes: 1, quorum: 1 }),
    (e: MeshError) => e.code === "not_enough_nodes",
  );
});

test("an encrypted database replicates and is recovered from replicas", async () => {
  const replicas = [await startNode(), await startNode(), await startNode()];
  const net = new MeshClient({ peers: replicas.map((r) => r.url), identity: publisher });
  const { genesis, key } = createLog(publisher, "demo-shop");
  await net.registerLog(genesis);
  const logId = logIdOf(genesis);
  const db: MeshDatabase = new MeshDatabase({
    identity: publisher,
    genesis,
    key,
    onEntry: async (e): Promise<void> => {
      assert.equal(await net.pushEntries(logId, [e]), 3);
    },
  });
  await db.put("orders", "o1", { total: 562, status: "placed" });
  await db.put("orders", "o1", { total: 562, status: "accepted" });
  await db.put("stock", "rice", 40);

  // a replica restarts and still has the log
  await replicas[0]!.stop();
  const reborn = new MeshNode({ ...replicas[0]!.opts, port: 0 });
  await reborn.start();
  nodes.push(reborn);

  const recovered = await new MeshClient({ peers: [reborn.url, replicas[1]!.url] }).fetchLog(genesis);
  assert.equal(recovered.length, 3);
  const state = materialize(genesis, recovered, key);
  assert.deepEqual(state.get("orders")!.get("o1"), { total: 562, status: "accepted" });
  assert.equal(JSON.stringify(recovered).includes("accepted"), false, "replicas hold ciphertext only");

  // a forged entry is refused by the node
  const res = await fetch(`${reborn.url}/v1/logs/${logId}/entries`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ entries: [{ ...recovered[2]!, seq: 4 }] }),
  });
  assert.equal(res.status, 400);
});

test("nodes advertise signed accelerators, match requirements, and run pm-accel-1 jobs", async () => {
  const gpuCap: AcceleratorCapability = {
    v: 1,
    kind: "gpu",
    vendor: "nvidia",
    model: "RTX 4090",
    count: 1,
    memoryMb: 24576,
    capabilities: { fp16: true, tops: 1321 },
  };
  const npuCap: AcceleratorCapability = {
    v: 1,
    kind: "npu",
    vendor: "qualcomm",
    model: "Hexagon",
    count: 1,
    memoryMb: 8192,
    capabilities: { int8: true, tops: 45 },
  };
  const mockRunner: AccelRunner = {
    async run(_spec, input) {
      return utf8(Buffer.from(input).toString().toUpperCase());
    },
  };

  const gpuNode = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "pm-node-")),
    identity: generateIdentity(),
    publishers: [publisher.publicKey],
    accelerators: [gpuCap],
    accelRunner: mockRunner,
  });
  const npuNode = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "pm-node-")),
    identity: generateIdentity(),
    publishers: [publisher.publicKey],
    accelerators: [npuCap],
  });
  await gpuNode.start();
  await npuNode.start();
  nodes.push(gpuNode, npuNode);

  const client = new MeshClient({ peers: [npuNode.url, gpuNode.url], identity: publisher, replication: 2 });
  const gpuInfo = await client.info(gpuNode.url);
  assert.equal(gpuInfo.capabilities.accelerate, true);
  assert.equal(gpuInfo.accelerators?.length, 1);

  const matched = await client.findAccelerators({ kind: "gpu", minMemoryMb: 16384, capabilities: { fp16: true } });
  assert.equal(matched.length, 1);
  assert.equal(matched[0]!.peer, gpuNode.url);

  const { cid: inputCid } = await client.putBlock(utf8("hello gpu"));
  const spec: AccelJobSpec = {
    v: 1,
    abi: "pm-accel-1",
    image: "ghcr.io/perqz/worker:v1",
    input: inputCid,
    accelerator: { kind: "gpu", minMemoryMb: 16384 },
    privacyTier: "isolated",
  };
  const out = await client.runAccelJob(spec, { nodes: 1, quorum: 1 });
  assert.equal(Buffer.from((await client.getBlock(out.output))!).toString(), "HELLO GPU");
  assert.equal(out.results[0]!.abi, "pm-accel-1");

  // StubAccelRunner on npuNode rejects pm-accel-1 execution with accel_runtime_unavailable
  const npuSpec: AccelJobSpec = {
    v: 1,
    abi: "pm-accel-1",
    image: "ghcr.io/perqz/npu-worker:v1",
    input: inputCid,
    accelerator: { kind: "npu", minMemoryMb: 4096 },
  };
  await assert.rejects(
    client.runAccelJob(npuSpec, { nodes: 1, quorum: 1 }),
    (e: MeshError) => e.code === "no_quorum" && e.message.includes("stubbed"),
  );
});

test("MeshNode rejects pm-accel-1 jobs with accelerator_busy when all slots are active", async () => {
  let releaseJob!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseJob = resolve;
  });
  const slowRunner: AccelRunner = {
    async run(_spec, input) {
      await gate;
      return input;
    },
  };
  const busyNode = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "pm-node-")),
    identity: generateIdentity(),
    publishers: [publisher.publicKey],
    accelerators: [{ v: 1, kind: "gpu", vendor: "nvidia", model: "RTX 4090", count: 1, memoryMb: 24576 }],
    accelRunner: slowRunner,
    maxConcurrentAccelJobs: 1,
  });
  await busyNode.start();
  nodes.push(busyNode);

  const client = new MeshClient({ peers: [busyNode.url], identity: publisher, replication: 1 });
  const { cid: inputCid } = await client.putBlock(utf8("busy test"));
  const spec: AccelJobSpec = {
    v: 1,
    abi: "pm-accel-1",
    image: "ghcr.io/perqz/worker:v1",
    input: inputCid,
    accelerator: { kind: "gpu", minMemoryMb: 16384 },
  };

  const first = client.runAccelJob(spec, { nodes: 1, quorum: 1 });
  // Wait briefly until the first job enters slowRunner
  await new Promise((r) => setTimeout(r, 30));
  const info = await client.info(busyNode.url);
  assert.equal(info.accelBusy, true);
  assert.equal((await client.findAccelerators({ kind: "gpu" }, { skipBusy: true })).length, 0);

  await assert.rejects(
    client.runAccelJob(spec, { nodes: 1, quorum: 1 }),
    (e: MeshError) => e.code === "no_quorum" && e.message.includes("busy"),
  );

  releaseJob();
  await first;
  const infoAfter = await client.info(busyNode.url);
  assert.equal(infoAfter.accelBusy, false);
});
