use perqz_mesh::*;
use serde_json::{json, Value};

fn v() -> Value {
    serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../spec/vectors.json")).unwrap()).unwrap()
}
fn s(v: &Value) -> &str {
    v.as_str().unwrap()
}
fn h(v: &Value) -> Vec<u8> {
    hex::decode(s(v)).unwrap()
}
fn seed_identity(v: &Value) -> Identity {
    Identity::from_seed(&h(&v["identity"]["seedHex"]).try_into().unwrap())
}

#[test]
fn cid_base32_canonical() {
    let v = v();
    for c in v["cid"].as_array().unwrap() {
        assert_eq!(cid_of(s(&c["utf8"]).as_bytes()), s(&c["cid"]));
    }
    for c in v["base32"].as_array().unwrap() {
        assert_eq!(base32(&h(&c["hex"])), s(&c["base32"]));
        assert_eq!(base32_decode(s(&c["base32"])).unwrap(), h(&c["hex"]));
    }
    for c in v["canonicalJson"].as_array().unwrap() {
        assert_eq!(canonical_json(&c["value"]), s(&c["canonical"]));
    }
}

#[test]
fn identity_signatures_seal() {
    let v = v();
    let id = seed_identity(&v);
    assert_eq!(id.public_key(), s(&v["identity"]["publicKey"]));
    assert_eq!(id.pkcs8(), s(&v["identity"]["privateKeyPkcs8"]));
    assert_eq!(Identity::from_pkcs8(s(&v["identity"]["privateKeyPkcs8"])).unwrap().public_key(), id.public_key());
    assert_eq!(node_id_of(&id.public_key()), s(&v["identity"]["nodeId"]));
    assert_eq!(id.sign(s(&v["signature"]["utf8"]).as_bytes()), s(&v["signature"]["sig"]));
    assert!(verify_object(&v["signedObject"]["valid"]));
    assert!(!verify_object(&v["signedObject"]["tampered"]));
    let sv = &v["seal"];
    assert_eq!(open(&h(&sv["keyHex"]), &h(&sv["sealedHex"]), s(&sv["aadUtf8"]).as_bytes()).unwrap(), s(&sv["plaintextUtf8"]).as_bytes());
    assert_eq!(open(&h(&sv["keyHex"]), &h(&sv["sealedHex"]), b"x").unwrap_err().code, "decrypt_failed");
}

#[test]
fn files_proofs_request_job() {
    let v = v();
    let f = &v["file"];
    let added = add_file(
        &MemoryStore::default(),
        s(&f["dataUtf8"]).as_bytes(),
        &FileOptions { chunk_size: Some(f["chunkSize"].as_u64().unwrap() as usize), name: Some(s(&f["name"]).into()), mime: Some(s(&f["mime"]).into()), key: None },
    )
    .unwrap();
    assert_eq!(added.root, s(&f["root"]));
    assert_eq!(canonical_json(&added.manifest), s(&f["manifestCanonical"]));
    let e = &v["encryptedFile"];
    let store = MemoryStore::default();
    for (_, b) in e["blocksHex"].as_object().unwrap() {
        store.put(&h(b)).unwrap();
    }
    let key: [u8; 32] = h(&e["keyHex"]).try_into().unwrap();
    assert_eq!(read_file(&store, s(&e["root"]), Some(&key)).unwrap(), s(&e["dataUtf8"]).as_bytes());
    assert_eq!(read_file(&store, s(&e["root"]), None).unwrap_err().code, "key_required");
    let c = &v["challenge"];
    assert_eq!(answer_challenge(s(&c["blockUtf8"]).as_bytes(), s(&c["nonce"])), s(&c["answer"]));
    let r = &v["request"];
    let id = seed_identity(&v);
    let hdrs = sign_request(&id, s(&r["method"]), s(&r["path"]), s(&r["bodyUtf8"]).as_bytes(), Some(s(&r["ts"]).parse().unwrap()));
    for (k, val) in hdrs {
        assert_eq!(val, s(&r["headers"][k.as_str()]));
    }
    assert_eq!(cid_of(&canonical_bytes(&v["job"]["spec"])), s(&v["job"]["jobId"]));
}

#[test]
fn logs() {
    let v = v();
    let l = &v["log"];
    let key = h(&l["keyHex"]);
    assert_eq!(log_id_of(&l["genesis"]), s(&l["logId"]));
    let entries: Vec<Value> = l["entries"].as_array().unwrap().clone();
    for (e, id) in entries.iter().zip(l["entryIds"].as_array().unwrap()) {
        assert_eq!(entry_id_of(e), s(id));
    }
    let state = materialize(&l["genesis"], &entries, &key).unwrap();
    assert_eq!(serde_json::to_value(&state).unwrap(), l["state"]);
    let mut tampered = entries.clone();
    tampered[0]["ts"] = json!(1);
    assert_eq!(recover(&l["genesis"], &[tampered, entries[..2].to_vec()]).unwrap().len(), 2);
}

#[test]
fn protobuf() {
    let v = v();
    let p = &v["protobuf"];
    let req = msg([("data", Pb::Bytes(h(&p["putBlockRequest"]["dataHex"]))), ("expectedCid", Pb::Str(s(&p["putBlockRequest"]["expectedCid"]).into()))]);
    assert_eq!(hex::encode(encode(method("PutBlock").unwrap().request, &req)), s(&p["putBlockRequest"]["hex"]));
    let im = &p["infoResponse"]["message"];
    let info = msg([
        ("protocol", Pb::U64(1)),
        ("version", Pb::Str(s(&im["version"]).into())),
        ("nodeId", Pb::Str(s(&im["nodeId"]).into())),
        ("publicKey", Pb::Str(s(&im["publicKey"]).into())),
        ("storage", Pb::Bool(true)),
        ("logs", Pb::Bool(true)),
        ("compute", Pb::Bool(false)),
        ("open", Pb::Bool(false)),
    ]);
    assert_eq!(hex::encode(encode(method("Info").unwrap().response, &info)), s(&p["infoResponse"]["hex"]));
    let fr = &p["frame"];
    let frame = msg([
        ("id", Pb::U64(7)),
        ("method", Pb::Str("PutBlock".into())),
        ("payload", Pb::Bytes(h(&fr["payloadHex"]))),
        ("auth", Pb::Msg(msg([("key", Pb::Str(s(&fr["auth"]["key"]).into())), ("ts", Pb::I64(fr["auth"]["ts"].as_i64().unwrap())), ("sig", Pb::Str(s(&fr["auth"]["sig"]).into()))]))),
    ]);
    assert_eq!(hex::encode(encode_frame(&frame)), s(&fr["hex"]));
    let back = decode_frame(&h(&fr["hex"])).unwrap();
    assert_eq!(back.get("auth"), frame.get("auth"));
    assert_eq!(back.get("payload"), frame.get("payload"));
}

#[test]
fn accel_vectors() {
    let v = v();
    let a = &v["accel"];
    assert!(verify_object(&a["capability"]));
    assert_eq!(cid_of(&canonical_bytes(&a["spec"])), s(&a["jobId"]));
}
