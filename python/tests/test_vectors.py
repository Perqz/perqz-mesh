import json
import pathlib
import unittest

import perqz_mesh as pm

V = json.loads((pathlib.Path(__file__).resolve().parents[2] / "spec" / "vectors.json").read_text(encoding="utf-8"))


class Vectors(unittest.TestCase):
    def test_cid_base32(self):
        for c in V["cid"]:
            self.assertEqual(pm.cid_of(c["utf8"].encode()), c["cid"])
        for b in V["base32"]:
            self.assertEqual(pm.base32(bytes.fromhex(b["hex"])), b["base32"])
            self.assertEqual(pm.base32_decode(b["base32"]), bytes.fromhex(b["hex"]))

    def test_canonical_json(self):
        for c in V["canonicalJson"]:
            self.assertEqual(pm.canonical_json(c["value"]), c["canonical"])

    def test_identity_and_signatures(self):
        ident = pm.Identity.from_seed(bytes.fromhex(V["identity"]["seedHex"]))
        self.assertEqual(ident.public_key, V["identity"]["publicKey"])
        self.assertEqual(ident.private_key_pkcs8, V["identity"]["privateKeyPkcs8"])
        self.assertEqual(pm.Identity.from_pkcs8(V["identity"]["privateKeyPkcs8"]).public_key, ident.public_key)
        self.assertEqual(pm.node_id_of(ident.public_key), V["identity"]["nodeId"])
        self.assertEqual(ident.sign(V["signature"]["utf8"].encode()), V["signature"]["sig"])
        self.assertTrue(pm.verify_object(V["signedObject"]["valid"]))
        self.assertFalse(pm.verify_object(V["signedObject"]["tampered"]))
        resigned = pm.sign_object(ident, {k: v for k, v in V["signedObject"]["valid"].items() if k not in ("sig", "signer")})
        self.assertEqual(resigned["sig"], V["signedObject"]["valid"]["sig"])

    def test_seal(self):
        s = V["seal"]
        key = bytes.fromhex(s["keyHex"])
        self.assertEqual(pm.open_sealed(key, bytes.fromhex(s["sealedHex"]), s["aadUtf8"].encode()), s["plaintextUtf8"].encode())
        with self.assertRaises(pm.MeshError):
            pm.open_sealed(key, bytes.fromhex(s["sealedHex"]), b"other")

    def test_files_and_proofs(self):
        f = V["file"]
        store = pm.MemoryStore()
        added = pm.add_file(store, f["dataUtf8"].encode(), chunk_size=f["chunkSize"], name=f["name"], mime=f["mime"])
        self.assertEqual(added["manifest"]["chunks"], f["chunks"])
        self.assertEqual(pm.canonical_json(added["manifest"]), f["manifestCanonical"])
        self.assertEqual(added["root"], f["root"])
        e = V["encryptedFile"]
        enc = pm.MemoryStore()
        for cid, h in e["blocksHex"].items():
            self.assertEqual(enc.put(bytes.fromhex(h)), cid)
        self.assertEqual(pm.read_file(enc, e["root"], key=bytes.fromhex(e["keyHex"])), e["dataUtf8"].encode())
        c = V["challenge"]
        self.assertEqual(pm.answer_challenge(c["blockUtf8"].encode(), c["nonce"]), c["answer"])

    def test_request_signing(self):
        r = V["request"]
        ident = pm.Identity.from_seed(bytes.fromhex(V["identity"]["seedHex"]))
        self.assertEqual(pm.request_message(r["method"], r["path"], r["ts"], r["bodyUtf8"].encode()).decode(), r["message"])
        self.assertEqual(pm.sign_request(ident, r["method"], r["path"], r["bodyUtf8"].encode(), int(r["ts"])), r["headers"])

    def test_job_id(self):
        j = V["job"]
        self.assertEqual(pm.cid_of(bytes.fromhex(j["moduleHex"])), j["spec"]["module"])
        self.assertEqual(pm.cid_of(pm.canonical_bytes(j["spec"])), j["jobId"])

    def test_log(self):
        lg = V["log"]
        key = bytes.fromhex(lg["keyHex"])
        self.assertEqual(pm.log_id_of(lg["genesis"]), lg["logId"])
        self.assertEqual([pm.entry_id_of(e) for e in lg["entries"]], lg["entryIds"])
        self.assertEqual([pm.decrypt_entry(e, key) for e in lg["entries"]], lg["ops"])
        self.assertEqual(pm.materialize(lg["genesis"], lg["entries"], key), lg["state"])
        tampered = [dict(lg["entries"][0], ts=1)] + lg["entries"][1:]
        self.assertEqual(len(pm.recover(lg["genesis"], [tampered, lg["entries"][:2]])), 2)

    def test_protobuf(self):
        p = V["protobuf"]
        req = {"data": bytes.fromhex(p["putBlockRequest"]["dataHex"]), "expectedCid": p["putBlockRequest"]["expectedCid"]}
        self.assertEqual(pm.encode(pm.METHODS["PutBlock"][0], req).hex(), p["putBlockRequest"]["hex"])
        self.assertEqual(pm.encode(pm.METHODS["Info"][1], p["infoResponse"]["message"]).hex(), p["infoResponse"]["hex"])
        f = p["frame"]
        frame = {"id": f["id"], "method": f["method"], "payload": bytes.fromhex(f["payloadHex"]), "auth": f["auth"], "response": False}
        self.assertEqual(pm.encode_frame(frame).hex(), f["hex"])
        back = pm.decode_frame(bytes.fromhex(f["hex"]))
        self.assertEqual(back["auth"], f["auth"])
        ident = pm.Identity.from_seed(bytes.fromhex(V["identity"]["seedHex"]))
        a = p["rpcAuth"]
        self.assertEqual(pm.sign_request(ident, "RPC", a["path"], bytes.fromhex(a["payloadHex"]), int(a["ts"])), a["headers"])

    def test_accel(self):
        a = V["accel"]
        self.assertTrue(pm.verify_object(a["capability"]))
        self.assertEqual(pm.cid_of(pm.canonical_bytes(a["spec"])), a["jobId"])
        self.assertTrue(pm.matches_accelerator(a["capability"], a["spec"]["accelerator"]))


if __name__ == "__main__":
    unittest.main()
