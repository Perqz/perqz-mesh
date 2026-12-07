import { test } from "node:test";
import assert from "node:assert/strict";
import { generateIdentity, MeshError } from "@perqz/mesh-core";
import {
  checkMultiEntry,
  createMultiLog,
  materializeMulti,
  type MultiLogEntry,
  MultiLogReplica,
  MultiLogWriter,
} from "./mlog.js";

const tick = () => new Promise((r) => setTimeout(r, 2));

/** The merge's tiebreak, mirrored so tests can predict the winner from the real entries. */
function later(a: MultiLogEntry, b: MultiLogEntry): MultiLogEntry {
  if (a.ts !== b.ts) return a.ts > b.ts ? a : b;
  if (a.writer !== b.writer) return a.writer > b.writer ? a : b;
  return a.seq > b.seq ? a : b;
}

function twoWriters() {
  const a = generateIdentity();
  const b = generateIdentity();
  const { genesis, key } = createMultiLog([a.publicKey, b.publicKey], "cart");
  return { a, b, genesis, key, wa: new MultiLogWriter(a, genesis, key), wb: new MultiLogWriter(b, genesis, key) };
}

test("replicas converge to the same state no matter what order entries arrive in", () => {
  const { genesis, key, wa, wb } = twoWriters();
  const e: MultiLogEntry[] = [
    wa.append([{ t: "cart", k: "apple", v: 1 }]),
    wb.append([{ t: "cart", k: "banana", v: 2 }]),
    wa.append([{ t: "cart", k: "apple", v: 3 }]), // concurrent conflict on "apple"
    wb.append([{ t: "cart", k: "apple", v: 4 }]),
  ];

  const forward = materializeMulti(genesis, e, key);
  const reversed = materializeMulti(genesis, [...e].reverse(), key);
  const shuffled = materializeMulti(genesis, [e[2]!, e[0]!, e[3]!, e[1]!], key);

  const asObj = (t: ReturnType<typeof materializeMulti>) => JSON.stringify([...(t.get("cart") ?? new Map())].sort());
  assert.equal(asObj(forward), asObj(reversed), "forward == reversed");
  assert.equal(asObj(forward), asObj(shuffled), "forward == shuffled");
  assert.equal(forward.get("cart")?.get("banana"), 2);
});

test("conflicting writes resolve last-writer-wins by the deterministic stamp", async () => {
  const { genesis, key, wa, wb } = twoWriters();
  const ea = wa.append([{ t: "cart", k: "x", v: "from-a" }]);
  await tick();
  const eb = wb.append([{ t: "cart", k: "x", v: "from-b" }]);

  const winner = later(ea, eb);
  const state = materializeMulti(genesis, [ea, eb], key);
  assert.equal(state.get("cart")?.get("x"), winner === ea ? "from-a" : "from-b");
  // eb has the later wall clock, so it wins regardless of which public key sorts higher.
  assert.equal(state.get("cart")?.get("x"), "from-b");
});

test("a later delete by any writer removes a key; a later set brings it back", async () => {
  const { genesis, key, wa, wb } = twoWriters();
  const set = wa.append([{ t: "cart", k: "x", v: 1 }]);
  await tick();
  const del = wb.append([{ t: "cart", k: "x", v: null }]);
  assert.equal(materializeMulti(genesis, [set, del], key).get("cart")?.get("x"), undefined, "later delete wins");

  await tick();
  const readd = wa.append([{ t: "cart", k: "x", v: 9 }]);
  assert.equal(materializeMulti(genesis, [set, del, readd], key).get("cart")?.get("x"), 9, "later set wins again");
});

test("an identity not listed in the genesis cannot write", () => {
  const { genesis, key } = twoWriters();
  const outsider = generateIdentity();
  assert.throws(() => new MultiLogWriter(outsider, genesis, key), MeshError);

  // And a replica rejects an entry from an unauthorized signer.
  const other = createMultiLog([outsider.publicKey], "cart");
  const alien = new MultiLogWriter(outsider, other.genesis, other.key).append([{ t: "cart", k: "x", v: 1 }]);
  const replica = new MultiLogReplica(genesis);
  assert.throws(() => replica.append([alien]), MeshError);
});

test("a replica detects a writer forking its own chain", () => {
  const a = generateIdentity();
  const b = generateIdentity();
  const { genesis, key } = createMultiLog([a.publicKey, b.publicKey], "cart");

  // Two writer instances for the SAME identity produce two different entries at seq 1.
  const one = new MultiLogWriter(a, genesis, key).append([{ t: "cart", k: "x", v: 1 }]);
  const two = new MultiLogWriter(a, genesis, key).append([{ t: "cart", k: "x", v: 2 }]);

  const replica = new MultiLogReplica(genesis);
  replica.append([one]);
  assert.throws(() => replica.append([two]), MeshError, "second entry at the same seq is a fork");
});

test("checkMultiEntry validates the per-writer chain", () => {
  const { genesis, wa } = twoWriters();
  const e1 = wa.append([{ t: "cart", k: "1", v: 1 }]);
  const e2 = wa.append([{ t: "cart", k: "2", v: 2 }]);
  assert.equal(checkMultiEntry(genesis, e1, null), null);
  assert.equal(checkMultiEntry(genesis, e2, e1), null);
  assert.equal(checkMultiEntry(genesis, e2, null), "bad_seq", "seq 2 cannot be the first entry");
});
