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
  isCid,
  MeshError,
  nodeIdOf,
  open,
  randomKey,
  seal,
  signObject,
  utf8,
  verifyCid,
  verifyObject,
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
