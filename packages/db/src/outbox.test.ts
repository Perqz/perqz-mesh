import { test } from "node:test";
import assert from "node:assert/strict";
import { generateIdentity } from "@perqz/mesh-core";
import { createLog, type LogEntry, LogWriter } from "./log.js";
import { MeshDatabase } from "./database.js";
import { Outbox, type OutboxStore } from "./outbox.js";

function writer() {
  const id = generateIdentity();
  const { genesis, key } = createLog(id, "orders");
  return { w: new LogWriter(id, genesis, key), id, genesis, key };
}

test("outbox buffers while offline and flushes in order on reconnect", async () => {
  let online = false;
  const delivered: LogEntry[] = [];
  const outbox = new Outbox(async (entries) => {
    if (!online) throw new Error("offline");
    delivered.push(...entries);
  });

  const { w } = writer();
  await outbox.add(w.append([{ t: "a", k: "1", v: 1 }]));
  await outbox.add(w.append([{ t: "a", k: "2", v: 2 }]));
  assert.equal(outbox.size, 2, "both writes are queued while offline");
  assert.equal(delivered.length, 0, "nothing delivered while offline");

  online = true;
  const r = await outbox.flush();
  assert.deepEqual(r, { sent: 2, remaining: 0 });
  assert.equal(outbox.size, 0, "queue drains on reconnect");
  assert.deepEqual(
    delivered.map((e) => e.seq),
    [1, 2],
    "entries are delivered in append order",
  );
});

test("outbox persists the queue so offline writes survive a restart", async () => {
  const saved: { entries: LogEntry[] } = { entries: [] };
  const store: OutboxStore = {
    load: () => saved.entries,
    save: (entries) => void (saved.entries = entries.map((e) => e)),
  };

  const { w } = writer();
  const e1 = w.append([{ t: "a", k: "1", v: 1 }]);
  const e2 = w.append([{ t: "a", k: "2", v: 2 }]);

  // First process: offline, writes queue and persist.
  const offline = new Outbox(async () => {
    throw new Error("offline");
  }, store);
  await offline.init();
  await offline.add(e1);
  await offline.add(e2);
  assert.equal(saved.entries.length, 2, "queue is persisted while offline");

  // "Restart": a fresh Outbox loads the persisted queue and delivers it once online.
  const delivered: LogEntry[] = [];
  const revived = new Outbox(async (entries) => void delivered.push(...entries), store);
  await revived.init();
  assert.equal(revived.size, 2, "restarted outbox restores the queued writes");
  const r = await revived.flush();
  assert.equal(r.sent, 2);
  assert.equal(saved.entries.length, 0, "persisted queue is cleared after delivery");
  assert.deepEqual(
    delivered.map((e) => e.seq),
    [1, 2],
  );
});

test("outbox keeps the queue when delivery fails partway", async () => {
  let allow = 1;
  const delivered: LogEntry[] = [];
  const outbox = new Outbox(
    async (entries) => {
      if (allow <= 0) throw new Error("offline");
      allow--;
      delivered.push(...entries);
    },
    undefined,
    1, // one entry per batch, so the second batch is the one that fails
  );

  const { w } = writer();
  const e1 = w.append([{ t: "a", k: "1", v: 1 }]);
  const e2 = w.append([{ t: "a", k: "2", v: 2 }]);
  outbox.pendingEntries(); // no-op read
  await outbox.add(e1); // delivers (allow 1 -> 0)
  await outbox.add(e2); // queued (delivery now fails)
  assert.equal(delivered.length, 1, "first entry went out before the link dropped");
  assert.equal(outbox.size, 1, "the undelivered entry stays queued");

  allow = 5;
  const r = await outbox.flush();
  assert.equal(r.sent, 1);
  assert.deepEqual(
    delivered.map((e) => e.seq),
    [1, 2],
  );
});

test("MeshDatabase routes entries through an outbox that replays on reconnect", async () => {
  const id = generateIdentity();
  const { genesis, key } = createLog(id, "orders");
  let online = false;
  const delivered: LogEntry[] = [];
  const outbox = new Outbox(async (entries) => {
    if (!online) throw new Error("offline");
    delivered.push(...entries);
  });
  const db = new MeshDatabase({ identity: id, genesis, key, onEntry: (e) => outbox.add(e) });

  await db.put("orders", "o1", { total: 100 });
  await db.put("orders", "o2", { total: 200 });
  assert.equal(outbox.size, 2, "writes made offline are buffered");
  assert.deepEqual(db.get("orders", "o1"), { total: 100 }, "local state updates immediately, offline or not");

  online = true;
  await outbox.flush();
  assert.equal(delivered.length, 2, "buffered writes replay to replicas once online");
});
