import { test } from "node:test";
import assert from "node:assert/strict";
import { generateIdentity, MeshError, randomKey, signObject } from "@perqz/mesh-core";
import { createLog, decryptEntry, entryIdOf, type LogEntry, LogReplica, LogWriter, materialize, MeshDatabase, recover } from "./index.js";

test("writer, replica and reader", () => {
  const owner = generateIdentity();
  const { genesis, key } = createLog(owner, "shop");
  const replica = new LogReplica(genesis);
  const db = new MeshDatabase({ identity: owner, genesis, key, onEntry: (e) => void replica.append([e]) });
  // A long, high-entropy canary carried inside the payload: a correct ciphertext can never
  // contain it, whereas a short needle like "562" collides with base64 by chance (flaky).
  const canary = "canary-7f3a9c21e4b84d6fa0c5-plaintext-must-not-leak";
  void db.put("orders", "o1", { total: 562, status: "placed", note: canary });
  void db.put("orders", "o2", { total: 90 });
  void db.batch([{ t: "orders", k: "o1", v: { total: 562, status: "packed", note: canary } }, { t: "orders", k: "o2", v: null }]);
  assert.deepEqual(db.get("orders", "o1"), { total: 562, status: "packed", note: canary });
  assert.equal(replica.entries.length, 3);

  // the replica holds only ciphertext — no plaintext of the payload leaks into stored entries
  const raw = JSON.stringify(replica.entries);
  assert.ok(!raw.includes(canary), "plaintext payload leaked into replica ciphertext");
  const state = materialize(genesis, replica.entries, key);
  assert.deepEqual([...state.get("orders")!.keys()], ["o1"]);
  assert.throws(() => decryptEntry(replica.entries[0]!, randomKey()), MeshError);

  // resume from stored entries
  const again = new MeshDatabase({ identity: owner, genesis, key, entries: replica.entries });
  assert.deepEqual(again.list("orders"), [["o1", { total: 562, status: "packed", note: canary }]]);
});

test("replicas refuse forged, reordered and edited entries", () => {
  const owner = generateIdentity();
  const { genesis, key } = createLog(owner, "books");
  const w = new LogWriter(owner, genesis, key);
  const e1 = w.append([{ t: "a", k: "1", v: 1 }]);
  const e2 = w.append([{ t: "a", k: "2", v: 2 }]);

  const r = new LogReplica(genesis);
  assert.throws(() => r.append([e2]), (e: MeshError) => e.code === "bad_seq");
  const intruder = generateIdentity();
  const { sig: _s, signer: _r, ...body } = e1;
  assert.throws(() => r.append([signObject(intruder, body)]), (e: MeshError) => e.code === "not_writer");
  assert.throws(() => r.append([{ ...e1, ts: e1.ts + 1 }]), (e: MeshError) => e.code === "bad_signature");
  assert.equal(r.append([e1, e2, e1]), 2);
  assert.throws(() => new LogWriter(intruder, genesis, key), (e: MeshError) => e.code === "not_writer");
});

test("a writer that signs two histories is caught", () => {
  const owner = generateIdentity();
  const { genesis, key } = createLog(owner, "fork");
  const a = new LogWriter(owner, genesis, key);
  const b = new LogWriter(owner, genesis, key);
  const a1 = a.append([{ t: "x", k: "k", v: "a" }]);
  const b1 = b.append([{ t: "x", k: "k", v: "b" }]);
  const r = new LogReplica(genesis);
  r.append([a1]);
  assert.throws(() => r.append([b1]), (e: MeshError) => e.code === "fork");
  assert.throws(() => recover(genesis, [[a1], [b1]]), (e: MeshError) => e.code === "fork");
});

test("recovery takes the longest valid copy", () => {
  const owner = generateIdentity();
  const { genesis, key } = createLog(owner, "recover");
  const w = new LogWriter(owner, genesis, key);
  const all: LogEntry[] = [];
  for (let i = 0; i < 5; i++) all.push(w.append([{ t: "n", k: String(i), v: i }]));
  const tampered = [...all.slice(0, 3), { ...all[3]!, data: all[2]!.data }, all[4]!];
  const got = recover(genesis, [all.slice(0, 2), tampered, all.slice(0, 4)]);
  assert.equal(got.length, 4);
  assert.equal(entryIdOf(got[3]!), entryIdOf(all[3]!));
  assert.equal(materialize(genesis, got, key).get("n")!.size, 4);
});
