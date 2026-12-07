import { test } from "node:test";
import assert from "node:assert/strict";
import { generateIdentity, MeshError } from "@perqz/mesh-core";
import { createLog, type LogEntry, LogWriter } from "./log.js";
import { MeshDatabase } from "./database.js";
import { checkSnapshot, compact, createSnapshot, materializeFrom, openSnapshot } from "./snapshot.js";

function freshLog() {
  const id = generateIdentity();
  const { genesis, key } = createLog(id, "orders");
  return { id, genesis, key, w: new LogWriter(id, genesis, key) };
}

test("a snapshot rebuilds the same state, from itself plus the entries after it", () => {
  const { id, genesis, key, w } = freshLog();
  const entries: LogEntry[] = [];
  entries.push(w.append([{ t: "orders", k: "o1", v: { total: 100 } }]));
  entries.push(w.append([{ t: "orders", k: "o2", v: { total: 200 } }]));

  const snap = createSnapshot(id, genesis, key, entries);
  assert.equal(checkSnapshot(genesis, snap, entries[1]), null, "snapshot verifies against the entry at its seq");
  assert.equal(snap.seq, 2);

  // State sealed in the snapshot matches a full materialize.
  const fromSnap = openSnapshot(snap, key);
  assert.deepEqual(fromSnap.get("orders")?.get("o1"), { total: 100 });
  assert.deepEqual(fromSnap.get("orders")?.get("o2"), { total: 200 });

  // Apply entries made after the snapshot, starting from the snapshot (not genesis).
  const e3 = w.append([{ t: "orders", k: "o2", v: { total: 250 } }]);
  const e4 = w.append([{ t: "orders", k: "o3", v: { total: 300 } }]);
  const state = materializeFrom(genesis, snap, key, [e3, e4]);
  assert.deepEqual(state.get("orders")?.get("o1"), { total: 100 }, "carried from the snapshot");
  assert.deepEqual(state.get("orders")?.get("o2"), { total: 250 }, "overwritten by a post-snapshot entry");
  assert.deepEqual(state.get("orders")?.get("o3"), { total: 300 }, "added after the snapshot");
});

test("compaction keeps only the entries after the snapshot, which still rebuild current state", () => {
  const { id, genesis, key, w } = freshLog();
  const all: LogEntry[] = [];
  for (let i = 1; i <= 5; i++) all.push(w.append([{ t: "t", k: String(i), v: i }]));

  const snap = createSnapshot(id, genesis, key, all.slice(0, 3)); // snapshot at seq 3
  const { drop, keep } = compact(all, snap);
  assert.deepEqual(drop.map((e) => e.seq), [1, 2, 3], "entries up to the snapshot can be discarded");
  assert.deepEqual(keep.map((e) => e.seq), [4, 5], "later entries are retained");

  // Rebuild from snapshot + kept entries only — the dropped ones are gone.
  const state = materializeFrom(genesis, snap, key, keep);
  for (let i = 1; i <= 5; i++) assert.equal(state.get("t")?.get(String(i)), i, `key ${i} present`);
});

test("materializeFrom rejects entries that do not continue the snapshot's chain", () => {
  const { id, genesis, key, w } = freshLog();
  const entries = [w.append([{ t: "t", k: "1", v: 1 }]), w.append([{ t: "t", k: "2", v: 2 }])];
  const snap = createSnapshot(id, genesis, key, entries);

  // An entry from a DIFFERENT log cannot be grafted onto this snapshot.
  const other = freshLog();
  const alien = other.w.append([{ t: "t", k: "x", v: 9 }]);
  const forged: LogEntry = { ...alien, seq: snap.seq + 1 };
  assert.throws(() => materializeFrom(genesis, snap, key, [forged]), MeshError);
});

test("checkSnapshot rejects a snapshot whose anchor entry does not match its seq", () => {
  const { id, genesis, key, w } = freshLog();
  const e1 = w.append([{ t: "t", k: "1", v: 1 }]);
  const e2 = w.append([{ t: "t", k: "2", v: 2 }]);
  const snap = createSnapshot(id, genesis, key, [e1, e2]);
  assert.equal(checkSnapshot(genesis, snap, e1), "snapshot_mismatch", "anchor at the wrong seq is caught");
  assert.equal(checkSnapshot(genesis, snap, e2), null);
});

test("MeshDatabase.snapshot() captures live state and replicas rebuild from it", async () => {
  const id = generateIdentity();
  const { genesis, key } = createLog(id, "orders");
  const tail: LogEntry[] = [];
  const db = new MeshDatabase({ identity: id, genesis, key, onEntry: (e) => void tail.push(e) });

  await db.put("orders", "o1", { total: 100 });
  await db.put("orders", "o2", { total: 200 });
  const snap = db.snapshot();
  tail.length = 0; // from here on, a replica only sees entries after the snapshot

  await db.put("orders", "o2", { total: 220 });
  await db.put("orders", "o3", { total: 300 });

  const rebuilt = materializeFrom(genesis, snap, key, tail);
  assert.deepEqual(rebuilt.get("orders")?.get("o1"), { total: 100 });
  assert.deepEqual(rebuilt.get("orders")?.get("o2"), { total: 220 });
  assert.deepEqual(rebuilt.get("orders")?.get("o3"), { total: 300 });
});
