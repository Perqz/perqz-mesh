use crate::core::*;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn log_id_of(genesis: &Value) -> String {
    cid_of(&canonical_bytes(genesis))
}
pub fn entry_id_of(entry: &Value) -> String {
    cid_of(&canonical_bytes(entry))
}
fn aad(log_id: &str, seq: i64) -> Vec<u8> {
    format!("pm-log:{log_id}:{seq}").into_bytes()
}

/// A new log: (genesis, log id, key).
pub fn create_log(writer: &Identity, name: &str) -> (Value, String, [u8; 32]) {
    let g = json!({"v": 1, "type": "pm-log", "name": name, "writer": writer.public_key(), "created": now_ms()});
    let id = log_id_of(&g);
    (g, id, random_key())
}

/// None when `entry` validly follows `prev`, else the error code.
pub fn check_entry(genesis: &Value, entry: &Value, prev: Option<&Value>) -> Option<&'static str> {
    if entry["v"] != 1 {
        return Some("bad_entry");
    }
    if entry["log"].as_str() != Some(log_id_of(genesis).as_str()) {
        return Some("wrong_log");
    }
    if entry["signer"] != genesis["writer"] {
        return Some("not_writer");
    }
    if !verify_object(entry) {
        return Some("bad_signature");
    }
    let want = prev.and_then(|p| p["seq"].as_i64()).map(|s| s + 1).unwrap_or(1);
    if entry["seq"].as_i64() != Some(want) {
        return Some("bad_seq");
    }
    let want_prev = prev.map(|p| Value::String(entry_id_of(p))).unwrap_or(Value::Null);
    if entry["prev"] != want_prev {
        return Some("bad_prev");
    }
    if !entry["data"].is_string() || entry["ts"].as_i64().is_none() {
        return Some("bad_entry");
    }
    None
}

pub struct LogWriter {
    id: Identity,
    key: [u8; 32],
    log_id: String,
    pub last: Option<Value>,
}

impl LogWriter {
    pub fn new(id: Identity, genesis: &Value, key: [u8; 32], last: Option<Value>) -> Result<Self> {
        if genesis["writer"].as_str() != Some(id.public_key().as_str()) {
            return Err(MeshError::new("not_writer", "identity is not this log's writer"));
        }
        Ok(LogWriter { log_id: log_id_of(genesis), id, key, last })
    }

    /// `ops`: JSON array of {"t","k","v"}; v = null deletes.
    pub fn append(&mut self, ops: &Value) -> Result<Value> {
        let seq = self.last.as_ref().and_then(|l| l["seq"].as_i64()).unwrap_or(0) + 1;
        let prev = self.last.as_ref().map(|l| Value::String(entry_id_of(l))).unwrap_or(Value::Null);
        let data = seal(&self.key, &canonical_bytes(ops), &aad(&self.log_id, seq))?;
        let mut body = Map::new();
        body.insert("v".into(), json!(1));
        body.insert("log".into(), json!(self.log_id));
        body.insert("seq".into(), json!(seq));
        body.insert("prev".into(), prev);
        body.insert("ts".into(), json!(now_ms()));
        body.insert("data".into(), json!(b64url(&data)));
        let e = Value::Object(sign_object(&self.id, &body));
        self.last = Some(e.clone());
        Ok(e)
    }
}

pub fn decrypt_entry(entry: &Value, key: &[u8]) -> Result<Value> {
    let data = from_b64url(entry["data"].as_str().unwrap_or(""))?;
    let plain = open(key, &data, &aad(entry["log"].as_str().unwrap_or(""), entry["seq"].as_i64().unwrap_or(0)))?;
    serde_json::from_slice(&plain).map_err(|_| MeshError::new("bad_entry", "ops"))
}

pub type Tables = BTreeMap<String, BTreeMap<String, Value>>;

/// Checks the chain and rebuilds the tables (needs the key).
pub fn materialize(genesis: &Value, entries: &[Value], key: &[u8]) -> Result<Tables> {
    let mut tables = Tables::new();
    let mut prev: Option<&Value> = None;
    for e in entries {
        if let Some(code) = check_entry(genesis, e, prev) {
            return Err(MeshError::new(code, format!("seq {}", e["seq"])));
        }
        for op in decrypt_entry(e, key)?.as_array().cloned().unwrap_or_default() {
            let t = tables.entry(op["t"].as_str().unwrap_or("").to_string()).or_default();
            let k = op["k"].as_str().unwrap_or("").to_string();
            if op["v"].is_null() {
                t.remove(&k);
            } else {
                t.insert(k, op["v"].clone());
            }
        }
        prev = Some(e);
    }
    Ok(tables)
}

pub fn valid_prefix(genesis: &Value, entries: &[Value]) -> Vec<Value> {
    let mut sorted = entries.to_vec();
    sorted.sort_by_key(|e| e["seq"].as_i64().unwrap_or(0));
    let mut out: Vec<Value> = vec![];
    for e in sorted {
        if check_entry(genesis, &e, out.last()).is_some() {
            break;
        }
        out.push(e);
    }
    out
}

/// The longest valid copy among replicas; fails on a fork.
pub fn recover(genesis: &Value, candidates: &[Vec<Value>]) -> Result<Vec<Value>> {
    let chains: Vec<Vec<Value>> = candidates.iter().map(|c| valid_prefix(genesis, c)).collect();
    let best = chains.iter().max_by_key(|c| c.len()).cloned().unwrap_or_default();
    for c in &chains {
        let n = c.len().min(best.len());
        if n > 0 && entry_id_of(&c[n - 1]) != entry_id_of(&best[n - 1]) {
            return Err(MeshError::new("fork", format!("replicas disagree at seq {n}")));
        }
    }
    Ok(best)
}
