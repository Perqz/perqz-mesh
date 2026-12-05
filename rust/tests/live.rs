//! Runs against a live node when PM_LIVE_HTTP, PM_LIVE_TCP and PM_LIVE_SEED (hex) are set.
use perqz_mesh::*;
use serde_json::{json, Value};

#[test]
fn live_node() {
    let (Ok(http), Ok(tcp), Ok(seed)) = (std::env::var("PM_LIVE_HTTP"), std::env::var("PM_LIVE_TCP"), std::env::var("PM_LIVE_SEED")) else {
        eprintln!("live test skipped (PM_LIVE_* not set)");
        return;
    };
    let me = Identity::from_seed(&hex::decode(seed).unwrap().try_into().unwrap());
    let mut c = HttpClient::new(vec![http.clone()], Some(me.clone()));
    c.replication = 1;
    let key = random_key();
    let data: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
    let added = add_file(&c, &data, &FileOptions { key: Some(key), ..Default::default() }).unwrap();
    assert_eq!(read_file(&c, &added.root, Some(&key)).unwrap(), data);
    let nonce = new_nonce();
    let block = c.get(&added.root).unwrap().unwrap();
    assert_eq!(c.challenge(&http, &added.root, &nonce).unwrap(), answer_challenge(&block, &nonce));

    let vectors: Value = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../spec/vectors.json")).unwrap()).unwrap();
    let module = c.put(&hex::decode(vectors["job"]["moduleHex"].as_str().unwrap()).unwrap()).unwrap();
    let input = c.put(b"from rust").unwrap();
    let result = c.run_job(&http, &json!({"v": 1, "abi": "pm-wasm-1", "module": module, "input": input})).unwrap();
    assert!(verify_object(&result));
    assert_eq!(c.get(result["output"].as_str().unwrap()).unwrap().unwrap(), b"FROM RUST");

    let (genesis, log_id, lkey) = create_log(&me, "rust-log");
    c.register_log(&genesis).unwrap();
    let mut w = LogWriter::new(me.clone(), &genesis, lkey, None).unwrap();
    let e1 = w.append(&json!([{"t": "orders", "k": "o1", "v": {"total": 562}}])).unwrap();
    let e2 = w.append(&json!([{"t": "orders", "k": "o1", "v": null}, {"t": "stock", "k": "rice", "v": 40}])).unwrap();
    assert_eq!(c.push_entries(&log_id, &[e1, e2]), 1);
    let got = c.fetch_log(&genesis).unwrap();
    let state = materialize(&genesis, &got, &lkey).unwrap();
    assert_eq!(serde_json::to_value(&state).unwrap(), json!({"orders": {}, "stock": {"rice": 40}}));
    let stranger = HttpClient::new(vec![http.clone()], Some(Identity::generate()));
    assert_eq!(stranger.put(b"spam").unwrap_err().code, "store_failed");

    let t = TcpClient::connect(&tcp, Some(me)).unwrap();
    assert_eq!(t.call("Info", &Message::new()).unwrap().get("protocol"), Some(&Pb::U64(1)));
    let big: Vec<u8> = (0..300_000u32).map(|i| (i % 7) as u8).collect();
    assert_eq!(t.put(&big).unwrap(), cid_of(&big));
    assert_eq!(t.get(&cid_of(&big)).unwrap().unwrap(), big);
    assert_eq!(t.get(&cid_of(b"missing")).unwrap(), None);
    let ts = TcpClient::connect(&tcp, Some(Identity::generate())).unwrap();
    assert_eq!(ts.put(b"x").unwrap_err().code, "forbidden");
}
