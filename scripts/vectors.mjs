// Generates spec/vectors.json: test data every Perqz Mesh implementation must reproduce or verify.
// Deterministic parts (hashes, ed25519 signatures, protobuf) must match exactly; sealed data (random IV)
// must open with the given key. Run: npm run build && node scripts/vectors.mjs
import { createPrivateKey, createPublicKey } from "node:crypto";
import { writeFileSync } from "node:fs";
import * as core from "@perqz/mesh-core";
import { addFile, answerChallenge, MemoryBlockStore } from "@perqz/mesh-storage";
import { jobIdOf, runWasm, uppercaseModule } from "@perqz/mesh-compute";
import { decryptEntry, entryIdOf, LogWriter, logIdOf, materialize } from "@perqz/mesh-db";
import { encodeFrame, encodeMessage, METHODS, requestMessage, signRequest } from "@perqz/mesh-wire";

const hex = (b) => Buffer.from(b).toString("hex");
const fromHex = (h) => new Uint8Array(Buffer.from(h, "hex"));

function identityFromSeed(seedHex) {
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seedHex, "hex")]);
  const spki = createPublicKey(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" });
  return { publicKey: core.b64url(spki.subarray(spki.length - 32)), privateKey: core.b64url(pkcs8) };
}

const seedHex = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"; // RFC 8032 test 1
const id = identityFromSeed(seedHex);
const v = { version: 1, generatedBy: "@perqz/mesh 0.1.0" };

v.cid = ["", "hello", "Perqz Mesh"].map((s) => ({ utf8: s, cid: core.cidOf(core.utf8(s)) }));
v.base32 = ["", "66", "666f", "666f6f", "666f6f62", "666f6f6261", "666f6f626172"].map((h) => ({ hex: h, base32: core.base32(fromHex(h)) }));
v.canonicalJson = [
  { b: 2, a: 1 },
  { z: [3, { y: true, x: null }], a: "é\n\"" },
  { nested: { k2: "v", k1: [] }, n: -42, big: 9007199254740991 },
].map((value) => ({ value, canonical: core.canonicalJson(value) }));

v.identity = { seedHex, publicKey: id.publicKey, privateKeyPkcs8: id.privateKey, nodeId: core.nodeIdOf(id.publicKey) };
const msg = "pm test message";
v.signature = { utf8: msg, sig: core.signBytes(id, core.utf8(msg)) };
const signed = core.signObject(id, { v: 1, hello: "world", n: 7 });
v.signedObject = { valid: signed, tampered: { ...signed, n: 8 } };

const key = fromHex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
v.seal = { keyHex: hex(key), aadUtf8: "ctx", plaintextUtf8: "secret", sealedHex: hex(core.seal(key, core.utf8("secret"), core.utf8("ctx"))) };

const store = new MemoryBlockStore();
const plain = await addFile(store, core.utf8("hello mesh!"), { chunkSize: 4, name: "hello.txt", mime: "text/plain" });
const blocksHex = async (cids) => Object.fromEntries(await Promise.all(cids.map(async (c) => [c, hex(await store.get(c))])));
v.file = {
  chunkSize: 4,
  dataUtf8: "hello mesh!",
  name: "hello.txt",
  mime: "text/plain",
  chunks: plain.manifest.chunks,
  manifestCanonical: core.canonicalJson(plain.manifest),
  root: plain.root,
};
const sealedFile = await addFile(store, core.utf8("sealed file contents"), { chunkSize: 8, key });
v.encryptedFile = { keyHex: hex(key), dataUtf8: "sealed file contents", root: sealedFile.root, blocksHex: await blocksHex(sealedFile.blocks) };

const nonce = "AAECAwQFBgcICQoLDA0ODw";
v.challenge = { blockUtf8: "proof me", cid: core.cidOf(core.utf8("proof me")), nonce, answer: answerChallenge(core.utf8("proof me"), { cid: "", nonce }) };

const ts = 1733500000000;
const body = core.utf8("block bytes");
const path = `/v1/blocks?cid=${core.cidOf(body)}`;
v.request = {
  method: "PUT",
  path,
  ts: String(ts),
  bodyUtf8: "block bytes",
  message: Buffer.from(requestMessage("PUT", path, String(ts), body)).toString("utf8"),
  headers: signRequest(id, "PUT", path, body, ts),
};

const mod = uppercaseModule();
const spec = { v: 1, abi: "pm-wasm-1", module: core.cidOf(mod), input: core.cidOf(core.utf8("hello, mesh")) };
const out = await runWasm(mod, core.utf8("hello, mesh"));
v.job = { moduleHex: hex(mod), inputUtf8: "hello, mesh", spec, specCanonical: core.canonicalJson(spec), jobId: jobIdOf(spec), outputUtf8: Buffer.from(out).toString(), outputCid: core.cidOf(out) };

const genesis = { v: 1, type: "pm-log", name: "vectors", writer: id.publicKey, created: ts };
const w = new LogWriter(id, genesis, key);
const opsList = [
  [{ t: "orders", k: "o1", v: { total: 562, status: "placed" } }],
  [{ t: "orders", k: "o1", v: { total: 562, status: "accepted" } }, { t: "stock", k: "rice", v: 40 }],
  [{ t: "stock", k: "rice", v: null }],
];
const entries = opsList.map((ops) => w.append(ops));
v.log = {
  genesis,
  genesisCanonical: core.canonicalJson(genesis),
  logId: logIdOf(genesis),
  keyHex: hex(key),
  entries,
  entryIds: entries.map(entryIdOf),
  ops: entries.map((e) => decryptEntry(e, key)),
  aadForSeq1: `pm-log:${logIdOf(genesis)}:1`,
  state: Object.fromEntries([...materialize(genesis, entries, key)].map(([t, m]) => [t, Object.fromEntries(m)])),
};

const putReq = { data: core.utf8("abc"), expectedCid: core.cidOf(core.utf8("abc")) };
const frame = { id: 7, method: "PutBlock", payload: encodeMessage(METHODS.PutBlock.request, putReq), auth: { key: id.publicKey, ts, sig: "c2ln" }, response: false };
v.protobuf = {
  putBlockRequest: { dataHex: hex(putReq.data), expectedCid: putReq.expectedCid, hex: hex(frame.payload) },
  infoResponse: {
    message: { protocol: 1, version: "0.1.0", nodeId: v.identity.nodeId, publicKey: id.publicKey, storage: true, logs: true, compute: false, open: false },
    hex: hex(encodeMessage(METHODS.Info.response, { protocol: 1, version: "0.1.0", nodeId: v.identity.nodeId, publicKey: id.publicKey, storage: true, logs: true, compute: false, open: false })),
  },
  frame: { id: 7, method: "PutBlock", payloadHex: hex(frame.payload), auth: frame.auth, response: false, hex: hex(encodeFrame(frame)) },
  rpcAuth: {
    method: "PutBlock",
    path: "/v1/rpc/PutBlock",
    ts: String(ts),
    payloadHex: hex(frame.payload),
    headers: signRequest(id, "RPC", "/v1/rpc/PutBlock", frame.payload, ts),
  },
};

writeFileSync("spec/vectors.json", JSON.stringify(v, null, 2) + "\n");
console.log("wrote spec/vectors.json");
