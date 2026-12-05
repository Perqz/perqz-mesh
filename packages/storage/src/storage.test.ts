import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeshError, randomKey, utf8 } from "@perqz/mesh-core";
import {
  addFile,
  answerChallenge,
  checkAnswer,
  FsBlockStore,
  MemoryBlockStore,
  newChallenge,
  prepareChallenges,
  readFile,
  respondToChallenge,
} from "./index.js";

const sample = (n: number) => new Uint8Array(n).map((_, i) => (i * 31 + 7) & 255);

for (const [label, make] of [
  ["memory", async () => new MemoryBlockStore()],
  ["filesystem", async () => new FsBlockStore(await mkdtemp(join(tmpdir(), "pm-store-")))],
] as const) {
  test(`${label} store: put, get, dedupe, delete`, async () => {
    const s = await make();
    const cid = await s.put(utf8("block"));
    assert.equal(await s.put(utf8("block")), cid);
    assert.equal(Buffer.from((await s.get(cid))!).toString(), "block");
    assert.deepEqual(await s.list(), [cid]);
    assert.equal(await s.size(), 5);
    await s.delete(cid);
    assert.equal(await s.get(cid), null);
  });

  test(`${label} store: files of many chunks, plain and encrypted`, async () => {
    const s = await make();
    const data = sample(1000);
    const plain = await addFile(s, data, { chunkSize: 128, name: "a.bin" });
    assert.equal(plain.manifest.chunks.length, 8);
    assert.deepEqual(await readFile(s, plain.root), data);

    const key = randomKey();
    const sealed = await addFile(s, data, { chunkSize: 128, key, name: "secret.bin" });
    assert.equal(sealed.manifest.name, undefined);
    assert.deepEqual(await readFile(s, sealed.root, { key }), data);
    await assert.rejects(readFile(s, sealed.root), (e: MeshError) => e.code === "key_required");
    await assert.rejects(readFile(s, sealed.root, { key: randomKey() }), (e: MeshError) => e.code === "decrypt_failed");
    // stored chunks are ciphertext
    for (const cid of sealed.manifest.chunks) {
      const block = (await s.get(cid))!;
      assert.ok(!Buffer.from(block).includes(Buffer.from(data.subarray(0, 32))));
    }
    const empty = await addFile(s, new Uint8Array(0));
    assert.equal((await readFile(s, empty.root)).length, 0);
  });
}

test("filesystem store reports a corrupted block", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pm-store-"));
  const s = new FsBlockStore(dir);
  const cid = await s.put(utf8("original"));
  await writeFile(join(dir, cid.slice(3, 5), cid), "tampered");
  await assert.rejects(s.get(cid), (e: MeshError) => e.code === "corrupt_block");
});

test("storage proofs", async () => {
  const s = new MemoryBlockStore();
  const block = utf8("proof me");
  const cid = await s.put(block);
  const [prepared] = prepareChallenges(cid, block, 3);
  assert.ok(checkAnswer(prepared!.expected, await respondToChallenge(s, prepared!)));
  assert.ok(!checkAnswer(prepared!.expected, answerChallenge(utf8("other"), prepared!)));
  assert.equal(await respondToChallenge(new MemoryBlockStore(), newChallenge(cid)), null);
});
