// Runs the compiled browser build under Node's Web Crypto (the same API browsers expose), proving it
// produces byte-identical results to the Node core and every other language.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  addFile,
  answerChallenge,
  base32,
  canonicalJson,
  cidOf,
  decodeMessage,
  encodeMessage,
  Frame,
  hex,
  identityFromSeed,
  isCid,
  LogWriter,
  materialize,
  MemoryStore,
  METHODS,
  nodeIdOf,
  open,
  readFile,
  recover,
  seal,
  signObject,
  tablesToObject,
  verifyObject,
} from "../dist/index.js";
import { signRequest } from "../dist/client.js";

const V = JSON.parse(readFileSync(fileURLToPath(new URL("../../../spec/vectors.json", import.meta.url)), "utf8"));
const unhex = (s) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));
const utf8 = (s) => new TextEncoder().encode(s);
const str = (b) => new TextDecoder().decode(b);

test("cid, base32, canonical json", async () => {
  for (const c of V.cid) assert.equal(await cidOf(utf8(c.utf8)), c.cid);
  for (const c of V.base32) assert.equal(base32(unhex(c.hex)), c.base32);
  for (const c of V.canonicalJson) assert.equal(canonicalJson(c.value), c.canonical);
});

test("identity, signatures, node id — bytes match the Node core", async () => {
  const id = await identityFromSeed(unhex(V.identity.seedHex));
  assert.equal(id.publicKey, V.identity.publicKey);
  assert.equal(id.privateKey, V.identity.privateKeyPkcs8);
  assert.equal(await nodeIdOf(id.publicKey), V.identity.nodeId);
  assert.equal(await verifyObject(V.signedObject.valid), true);
  assert.equal(await verifyObject(V.signedObject.tampered), false);
  const { sig, signer, ...body } = V.signedObject.valid;
  assert.equal((await signObject(id, body)).sig, V.signedObject.valid.sig);
});

test("seal / open", async () => {
  const s = V.seal;
  assert.equal(str(await open(unhex(s.keyHex), unhex(s.sealedHex), utf8(s.aadUtf8))), s.plaintextUtf8);
  await assert.rejects(() => open(unhex(s.keyHex), unhex(s.sealedHex), utf8("x")), /decrypt_failed/);
  const round = await seal(unhex(s.keyHex), utf8("hi"), utf8("ctx"));
  assert.equal(str(await open(unhex(s.keyHex), round, utf8("ctx"))), "hi");
});

test("files, manifest, proofs", async () => {
  const f = V.file;
  const added = await addFile(new MemoryStore(), utf8(f.dataUtf8), { chunkSize: f.chunkSize, name: f.name, mime: f.mime });
  assert.equal(added.root, f.root);
  assert.equal(canonicalJson(added.manifest), f.manifestCanonical);
  const e = V.encryptedFile;
  const store = new MemoryStore();
  for (const h of Object.values(e.blocksHex)) await store.put(unhex(h));
  assert.equal(str(await readFile(store, e.root, { key: unhex(e.keyHex) })), e.dataUtf8);
  assert.equal(await answerChallenge(utf8(V.challenge.blockUtf8), V.challenge.nonce), V.challenge.answer);
});

test("request signing", async () => {
  const id = await identityFromSeed(unhex(V.identity.seedHex));
  const r = V.request;
  assert.deepEqual(await signRequest(id, r.method, r.path, utf8(r.bodyUtf8), Number(r.ts)), r.headers);
  const ra = V.protobuf.rpcAuth;
  assert.deepEqual(await signRequest(id, "RPC", ra.path, unhex(ra.payloadHex), Number(ra.ts)), ra.headers);
});

test("logs: chain, materialize, recover, own writer", async () => {
  const id = await identityFromSeed(unhex(V.identity.seedHex));
  const l = V.log;
  assert.equal(JSON.stringify(tablesToObject(await materialize(l.genesis, l.entries, unhex(l.keyHex)))), JSON.stringify(l.state));
  const tampered = l.entries.map((e, i) => (i === 0 ? { ...e, ts: 1 } : e));
  assert.equal((await recover(l.genesis, [tampered, l.entries.slice(0, 2)])).length, 2);
  const key = unhex(l.keyHex);
  const genesis = { v: 1, type: "pm-log", name: "web", writer: id.publicKey, created: 1 };
  const w = new LogWriter(id, genesis, key);
  const all = [await w.append([{ t: "t", k: "a", v: 1 }]), await w.append([{ t: "t", k: "a", v: null }, { t: "t", k: "b", v: "x" }])];
  assert.equal(JSON.stringify(tablesToObject(await materialize(genesis, all, key))), JSON.stringify({ t: { b: "x" } }));
});

test("protobuf frames match the vectors", () => {
  const pb = V.protobuf;
  assert.equal(hex(encodeMessage(METHODS.PutBlock.request, { data: unhex(pb.putBlockRequest.dataHex), expectedCid: pb.putBlockRequest.expectedCid })), pb.putBlockRequest.hex);
  assert.equal(hex(encodeMessage(METHODS.Info.response, pb.infoResponse.message)), pb.infoResponse.hex);
  const a = pb.frame.auth;
  assert.equal(hex(encodeMessage(Frame, { id: 7, method: "PutBlock", payload: unhex(pb.frame.payloadHex), auth: { key: a.key, ts: a.ts, sig: a.sig } })), pb.frame.hex);
  const back = decodeMessage(Frame, unhex(pb.frame.hex));
  assert.equal(back.method, "PutBlock");
  assert.deepEqual(back.payload, unhex(pb.frame.payloadHex));
  assert.equal(isCid(V.cid[1].cid), true);
  assert.equal(isCid("nope"), false);
});
