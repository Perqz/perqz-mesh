import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, generateIdentity } from "@perqz/mesh-core";
import { createLog, type LogEntry, LogWriter } from "@perqz/mesh-db";
import { connectNode, MeshNode } from "./index.js";

const parseEntries = (res: { entriesJson?: Uint8Array[] }): LogEntry[] =>
  (res.entriesJson ?? []).map((b) => JSON.parse(Buffer.from(b).toString()) as LogEntry);

test("subscribe: a client receives log entries live as they are appended", async () => {
  const publisher = generateIdentity();
  const dir = await mkdtemp(join(tmpdir(), "mesh-sub-"));
  const node = new MeshNode({ dataDir: dir, identity: generateIdentity(), port: 0, publishers: [publisher.publicKey] });
  const url = await node.start();
  after(() => node.stop());
  const wsUrl = `${url.replace("http", "ws")}/v1/ws`;

  const { genesis, logId, key } = createLog(publisher, "orders");
  const writerRpc = await connectNode(wsUrl, publisher);
  after(() => writerRpc.close());
  const { log } = await writerRpc.call<{ log: string }>("RegisterLog", { genesisJson: canonicalBytes(genesis) });
  assert.equal(log, logId);

  // Subscribe on a second channel and collect what gets pushed.
  const subRpc = await connectNode(wsUrl);
  after(() => subRpc.close());
  const received: LogEntry[] = [];
  let gotTwo!: () => void;
  const twoArrived = new Promise<void>((r) => (gotTwo = r));
  const sub = subRpc.subscribe("Subscribe", { log, since: 0 }, (res) => {
    received.push(...parseEntries(res as { entriesJson?: Uint8Array[] }));
    if (received.length >= 2) gotTwo();
  });
  after(() => sub.close());
  // Round-trip on the same channel: once this resolves, the Subscribe frame has been registered server-side
  // (one channel delivers frames in order), so the append below cannot race ahead of the subscription.
  await subRpc.info();

  const w = new LogWriter(publisher, genesis, key);
  const e1 = w.append([{ t: "orders", k: "o1", v: { total: 100 } }]);
  const e2 = w.append([{ t: "orders", k: "o2", v: { total: 200 } }]);
  await writerRpc.call("AppendEntries", { log, entriesJson: [canonicalBytes(e1), canonicalBytes(e2)] });

  await twoArrived;
  assert.equal(received.length, 2, "subscriber received both appended entries live, without polling");
  assert.equal(received[0]!.seq, 1);
  assert.equal(received[1]!.seq, 2);
});

test("subscribe: catch-up delivers entries that existed before the subscription", async () => {
  const publisher = generateIdentity();
  const dir = await mkdtemp(join(tmpdir(), "mesh-sub-catchup-"));
  const node = new MeshNode({ dataDir: dir, identity: generateIdentity(), port: 0, publishers: [publisher.publicKey] });
  const url = await node.start();
  after(() => node.stop());
  const wsUrl = `${url.replace("http", "ws")}/v1/ws`;

  const { genesis, key } = createLog(publisher, "orders");
  const writerRpc = await connectNode(wsUrl, publisher);
  after(() => writerRpc.close());
  const { log } = await writerRpc.call<{ log: string }>("RegisterLog", { genesisJson: canonicalBytes(genesis) });
  const w = new LogWriter(publisher, genesis, key);
  await writerRpc.call("AppendEntries", { log, entriesJson: [canonicalBytes(w.append([{ t: "a", k: "1", v: 1 }]))] });

  const subRpc = await connectNode(wsUrl);
  after(() => subRpc.close());
  const caughtUp = new Promise<LogEntry[]>((resolve) => {
    subRpc.subscribe("Subscribe", { log, since: 0 }, (res) => resolve(parseEntries(res as { entriesJson?: Uint8Array[] })));
  });
  const entries = await caughtUp;
  assert.equal(entries.length, 1, "subscription catches up on the entry that already existed");
  assert.equal(entries[0]!.seq, 1);
});
