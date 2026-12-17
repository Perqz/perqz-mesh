import { test } from "node:test";
import assert from "node:assert/strict";
import {
  base32,
  base32Decode,
  canonicalJson,
  chunkBytes,
  cidOf,
  decodeManifest,
  encodeManifest,
  generateIdentity,
  generateHybridKemKeyPair,
  isCid,
  MeshError,
  nodeIdOf,
  open,
  openForRecipient,
  type PqcKemProvider,
  type PqcSignProvider,
  randomKey,
  seal,
  sealForRecipient,
  signObject,
  signObjectHybrid,
  utf8,
  verifyCid,
  verifyObject,
  verifyObjectHybrid,
} from "./index.js";

test("content IDs are stable, 55 characters, and detect changes", () => {
  const a = cidOf(utf8("hello"));
  assert.equal(a, cidOf(utf8("hello")));
  assert.equal(a.length, 55);
  assert.ok(isCid(a));
  assert.ok(verifyCid(a, utf8("hello")));
  assert.ok(!verifyCid(a, utf8("hellp")));
  assert.ok(!isCid("pm1ABC"));
});

test("base32 round-trips", () => {
  for (const len of [0, 1, 5, 31, 32, 33]) {
    const bytes = new Uint8Array(len).map((_, i) => (i * 37) & 255);
    assert.deepEqual(base32Decode(base32(bytes)), bytes);
  }
});

test("canonical JSON sorts keys and drops undefined", () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, { d: "x", c: undefined }] }), '{"a":[true,null,{"d":"x"}],"b":1}');
  assert.throws(() => canonicalJson({ n: Number.NaN }));
});

test("signed objects verify and reject tampering", () => {
  const id = generateIdentity();
  const s = signObject(id, { hello: "world", n: 1 });
  assert.equal(s.signer, id.publicKey);
  assert.ok(verifyObject(s));
  assert.ok(!verifyObject({ ...s, n: 2 }));
  assert.ok(!verifyObject({ ...s, signer: generateIdentity().publicKey }));
  assert.match(nodeIdOf(id.publicKey), /^pmn[a-z2-7]{26}$/);
});

test("sealed data opens only with the right key and context", () => {
  const key = randomKey();
  const box = seal(key, utf8("secret"), utf8("ctx"));
  assert.equal(Buffer.from(open(key, box, utf8("ctx"))).toString(), "secret");
  assert.throws(() => open(randomKey(), box, utf8("ctx")), MeshError);
  assert.throws(() => open(key, box, utf8("other")), MeshError);
  const bad = box.slice();
  bad[14] = (bad[14] ?? 0) ^ 1;
  assert.throws(() => open(key, bad, utf8("ctx")), MeshError);
  assert.notDeepEqual(seal(key, utf8("secret")), seal(key, utf8("secret")));
});

test("chunking and manifests", () => {
  const data = new Uint8Array(10);
  assert.deepEqual(
    chunkBytes(data, 4).map((c) => c.length),
    [4, 4, 2],
  );
  assert.equal(chunkBytes(new Uint8Array(0)).length, 0);
  const m = { v: 1 as const, type: "file" as const, size: 10, chunkSize: 4, chunks: [cidOf(data)] };
  assert.deepEqual(decodeManifest(encodeManifest(m)), m);
  assert.throws(() => decodeManifest(utf8('{"v":2}')), MeshError);
});

test("hybrid KEM sealing (X25519 + optional ML-KEM-768) and hybrid signatures", () => {
  const kp = generateHybridKemKeyPair();
  const env = sealForRecipient(kp.publicKey, utf8("quantum-ready"), utf8("aad1"));
  assert.equal(env.capsule.alg, "x25519-hkdf-sha256");
  assert.equal(Buffer.from(openForRecipient(kp, env, utf8("aad1"))).toString(), "quantum-ready");
  assert.throws(() => openForRecipient(kp, env, utf8("wrong-aad")), MeshError);
  assert.throws(() => openForRecipient(generateHybridKemKeyPair(), env, utf8("aad1")), MeshError);

  // Hybrid X25519 + ML-KEM-768 via PqcKemProvider
  const shared = randomKey();
  const mockKem: PqcKemProvider = {
    encapsulate: () => ({ sharedSecret: shared, ciphertextB64Url: "mock_ct" }),
    decapsulate: (_dk, ct) => {
      assert.equal(ct, "mock_ct");
      return shared;
    },
  };
  const pqKp = generateHybridKemKeyPair({ publicKey: "mock_ek", privateKey: "mock_dk" });
  const pqEnv = sealForRecipient(pqKp.publicKey, utf8("mlkem-msg"), utf8("aad2"), mockKem);
  assert.equal(pqEnv.capsule.alg, "x25519+ml-kem-768");
  assert.equal(Buffer.from(openForRecipient(pqKp, pqEnv, utf8("aad2"), mockKem)).toString(), "mlkem-msg");
  assert.throws(() => openForRecipient(pqKp, pqEnv, utf8("aad2")), (e: MeshError) => e.code === "pqc_unavailable");

  // Hybrid Ed25519 + ML-DSA-65 signature
  const id = generateIdentity();
  const mockSign: PqcSignProvider = {
    alg: "ml-dsa-65",
    publicKey: "pq_pub_1",
    sign: (d) => Buffer.from(d).toString("base64url").slice(0, 16),
    verify: (pk, d, s) => pk === "pq_pub_1" && s === Buffer.from(d).toString("base64url").slice(0, 16),
  };
  const signed = signObjectHybrid(id, { v: 1, msg: "hi" }, mockSign);
  assert.ok(verifyObjectHybrid(signed, mockSign));
  assert.equal(verifyObjectHybrid({ ...signed, msg: "tampered" }, mockSign), false);
});
