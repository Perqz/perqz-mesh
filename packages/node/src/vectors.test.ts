import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as core from "@perqz/mesh-core";
import { MemoryBlockStore, readFile } from "@perqz/mesh-storage";
import { jobIdOf } from "@perqz/mesh-compute";
import { accelJobIdOf, verifyAcceleratorCapability } from "@perqz/mesh-accelerate";
import { entryIdOf, logIdOf, materialize, type LogEntry } from "@perqz/mesh-db";
import { encodeFrame, encodeMessage, METHODS, verifyRequest } from "@perqz/mesh-wire";

// The reference implementation must keep verifying the published cross-language vectors.
const V = JSON.parse(readFileSync(fileURLToPath(new URL("../../../spec/vectors.json", import.meta.url)), "utf8"));
const hex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

test("reference implementation matches spec/vectors.json", async () => {
  for (const c of V.cid) assert.equal(core.cidOf(core.utf8(c.utf8)), c.cid);
  for (const c of V.canonicalJson) assert.equal(core.canonicalJson(c.value), c.canonical);
  const id = { publicKey: V.identity.publicKey, privateKey: V.identity.privateKeyPkcs8 };
  assert.equal(core.signBytes(id, core.utf8(V.signature.utf8)), V.signature.sig);
  assert.ok(core.verifyObject(V.signedObject.valid));
  assert.ok(!core.verifyObject(V.signedObject.tampered));
  assert.equal(Buffer.from(core.open(hex(V.seal.keyHex), hex(V.seal.sealedHex), core.utf8(V.seal.aadUtf8))).toString(), V.seal.plaintextUtf8);
  const store = new MemoryBlockStore();
  for (const h of Object.values(V.encryptedFile.blocksHex) as string[]) await store.put(hex(h));
  assert.equal(Buffer.from(await readFile(store, V.encryptedFile.root, { key: hex(V.encryptedFile.keyHex) })).toString(), V.encryptedFile.dataUtf8);
  assert.equal(
    verifyRequest(V.request.headers, V.request.method, V.request.path, core.utf8(V.request.bodyUtf8), Number(V.request.ts)),
    V.identity.publicKey,
  );
  assert.equal(jobIdOf(V.job.spec), V.job.jobId);
  assert.equal(logIdOf(V.log.genesis), V.log.logId);
  assert.deepEqual((V.log.entries as LogEntry[]).map(entryIdOf), V.log.entryIds);
  const state = materialize(V.log.genesis, V.log.entries, hex(V.log.keyHex));
  assert.deepEqual(Object.fromEntries([...state].map(([t, m]) => [t, Object.fromEntries(m)])), V.log.state);
  const p = V.protobuf;
  assert.equal(
    Buffer.from(encodeMessage(METHODS.PutBlock!.request, { data: hex(p.putBlockRequest.dataHex), expectedCid: p.putBlockRequest.expectedCid })).toString("hex"),
    p.putBlockRequest.hex,
  );
  assert.equal(
    Buffer.from(encodeFrame({ id: 7, method: "PutBlock", payload: hex(p.frame.payloadHex), auth: p.frame.auth, response: false })).toString("hex"),
    p.frame.hex,
  );
  assert.ok(verifyAcceleratorCapability(V.accel.capability));
  assert.equal(accelJobIdOf(V.accel.spec), V.accel.jobId);
});
