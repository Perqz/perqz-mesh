use crate::core::*;
use crate::files::{BlockSink, BlockSource};
use crate::logs::{log_id_of, recover};
use crate::wire::*;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The signed text of spec 9.
pub fn request_message(method: &str, path: &str, ts: &str, body: &[u8]) -> String {
    format!("pm-req:1\n{}\n{}\n{}\n{}", method.to_uppercase(), path, ts, hex::encode(sha256(body)))
}

/// (x-pm-key, x-pm-ts, x-pm-sig). `now_ms` = None uses the clock.
pub fn sign_request(id: &Identity, method: &str, path: &str, body: &[u8], now_ms: Option<i64>) -> [(String, String); 3] {
    let ts = now_ms
        .unwrap_or_else(|| SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0))
        .to_string();
    let sig = id.sign(request_message(method, path, &ts, body).as_bytes());
    [("x-pm-key".into(), id.public_key()), ("x-pm-ts".into(), ts), ("x-pm-sig".into(), sig)]
}

/// Writes each block to `replication` nodes and reads from whichever returns the right bytes.
pub struct HttpClient {
    pub peers: Vec<String>,
    pub identity: Option<Identity>,
    pub replication: usize,
    agent: ureq::Agent,
}

impl HttpClient {
    pub fn new(peers: Vec<String>, identity: Option<Identity>) -> Self {
        let peers = peers.into_iter().map(|p| p.trim_end_matches('/').to_string()).collect();
        HttpClient { peers, identity, replication: 2, agent: ureq::AgentBuilder::new().timeout(Duration::from_secs(30)).build() }
    }

    fn send(&self, peer: &str, method: &str, path: &str, body: Option<&[u8]>, signed: bool, ctype: &str) -> Result<(u16, Vec<u8>)> {
        let mut req = self.agent.request(method, &format!("{peer}{path}"));
        if signed {
            let id = self.identity.as_ref().ok_or_else(|| MeshError::new("identity_required", "writes need an identity"))?;
            for (k, v) in sign_request(id, method, path, body.unwrap_or(&[]), None) {
                req = req.set(&k, &v);
            }
        }
        let res = match body {
            Some(b) => req.set("content-type", ctype).send_bytes(b),
            None => req.call(),
        };
        let res = match res {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(e) => return Err(MeshError::new("network", e.to_string())),
        };
        let status = res.status();
        let mut out = vec![];
        res.into_reader().read_to_end(&mut out).map_err(|e| MeshError::new("network", e.to_string()))?;
        Ok((status, out))
    }

    fn json(&self, peer: &str, method: &str, path: &str, body: Option<&Value>, signed: bool) -> Result<Value> {
        let b = body.map(|v| serde_json::to_vec(v).unwrap());
        let (status, data) = self.send(peer, method, path, b.as_deref(), signed, "application/json")?;
        let v: Value = serde_json::from_slice(&data).unwrap_or(Value::Null);
        if status >= 400 {
            let code = v["error"].as_str().map(String::from).unwrap_or(format!("http_{status}"));
            return Err(MeshError::new(&code, format!("{peer}: {}", v["message"].as_str().unwrap_or(""))));
        }
        Ok(v)
    }

    pub fn info(&self, peer: &str) -> Result<Value> {
        self.json(peer, "GET", "/v1/info", None, false)
    }

    pub fn challenge(&self, peer: &str, cid: &str, nonce: &str) -> Result<String> {
        let v = self.json(peer, "POST", "/v1/challenge", Some(&json!({"cid": cid, "nonce": nonce})), false)?;
        Ok(v["answer"].as_str().unwrap_or("").to_string())
    }

    pub fn run_job(&self, peer: &str, spec: &Value) -> Result<Value> {
        Ok(self.json(peer, "POST", "/v1/jobs", Some(&json!({"spec": spec})), true)?["result"].clone())
    }

    pub fn register_log(&self, genesis: &Value) -> Result<usize> {
        let n = self.peers.iter().filter(|p| self.json(p, "POST", "/v1/logs", Some(&json!({"genesis": genesis})), true).is_ok()).count();
        if n == 0 {
            return Err(MeshError::new("store_failed", "no node accepted the log"));
        }
        Ok(n)
    }

    pub fn push_entries(&self, log_id: &str, entries: &[Value]) -> usize {
        let path = format!("/v1/logs/{log_id}/entries");
        self.peers.iter().filter(|p| self.json(p, "POST", &path, Some(&json!({"entries": entries})), false).is_ok()).count()
    }

    pub fn fetch_log(&self, genesis: &Value) -> Result<Vec<Value>> {
        let id = log_id_of(genesis);
        let mut copies = vec![];
        'peers: for p in &self.peers {
            let mut all: Vec<Value> = vec![];
            loop {
                let Ok(v) = self.json(p, "GET", &format!("/v1/logs/{id}/entries?since={}", all.len()), None, false) else { continue 'peers };
                let batch = v["entries"].as_array().cloned().unwrap_or_default();
                let n = batch.len();
                all.extend(batch);
                if n < 1000 {
                    break;
                }
            }
            copies.push(all);
        }
        recover(genesis, &copies)
    }
}

impl BlockSink for HttpClient {
    fn put(&self, data: &[u8]) -> Result<String> {
        let cid = cid_of(data);
        let mut stored = 0;
        let mut errs = vec![];
        for p in &self.peers {
            if stored >= self.replication {
                break;
            }
            match self.send(p, "PUT", &format!("/v1/blocks?cid={cid}"), Some(data), true, "application/octet-stream") {
                Ok((200, _)) => stored += 1,
                Ok((s, _)) => errs.push(format!("{p}: {s}")),
                Err(e) => errs.push(format!("{p}: {e}")),
            }
        }
        if stored == 0 {
            return Err(MeshError::new("store_failed", errs.join("; ")));
        }
        Ok(cid)
    }
}

impl BlockSource for HttpClient {
    fn get(&self, cid: &str) -> Result<Option<Vec<u8>>> {
        for p in &self.peers {
            if let Ok((200, b)) = self.send(p, "GET", &format!("/v1/blocks/{cid}"), None, false, "") {
                if cid_of(&b) == cid {
                    return Ok(Some(b));
                }
            }
        }
        Ok(None)
    }
}

/// Framed connection to one node ("tcp://host:port").
pub struct TcpClient {
    inner: Mutex<(TcpStream, u64)>,
    identity: Option<Identity>,
}

impl TcpClient {
    pub fn connect(address: &str, identity: Option<Identity>) -> Result<Self> {
        let host = address.strip_prefix("tcp://").ok_or_else(|| MeshError::new("bad_address", "expected tcp://host:port"))?;
        let s = TcpStream::connect(host).map_err(|e| MeshError::new("network", e.to_string()))?;
        s.set_read_timeout(Some(Duration::from_secs(30))).ok();
        s.set_nodelay(true).ok();
        Ok(TcpClient { inner: Mutex::new((s, 1)), identity })
    }

    pub fn call(&self, method_name: &str, request: &Message) -> Result<Message> {
        let def = method(method_name).ok_or_else(|| MeshError::new("unknown_method", method_name))?;
        let payload = encode(def.request, request);
        let mut guard = self.inner.lock().unwrap();
        let id = guard.1;
        guard.1 += 1;
        let mut frame = msg([
            ("id", Pb::U64(id)),
            ("method", Pb::Str(method_name.into())),
            ("payload", Pb::Bytes(payload.clone())),
        ]);
        if def.write {
            let me = self.identity.as_ref().ok_or_else(|| MeshError::new("identity_required", method_name))?;
            let [(_, key), (_, ts), (_, sig)] = sign_request(me, "RPC", &format!("/v1/rpc/{method_name}"), &payload, None);
            frame.insert(
                "auth".into(),
                Pb::Msg(msg([("key", Pb::Str(key)), ("ts", Pb::I64(ts.parse().unwrap_or(0))), ("sig", Pb::Str(sig))])),
            );
        }
        let data = encode_frame(&frame);
        let mut out = vec![];
        put_uvarint(&mut out, data.len() as u64);
        out.extend(data);
        let net = |e: std::io::Error| MeshError::new("network", e.to_string());
        guard.0.write_all(&out).map_err(net)?;
        loop {
            let (mut len, mut shift) = (0u64, 0);
            loop {
                let mut b = [0u8; 1];
                guard.0.read_exact(&mut b).map_err(net)?;
                len |= ((b[0] & 0x7f) as u64) << shift;
                if b[0] & 0x80 == 0 {
                    break;
                }
                shift += 7;
            }
            if len > 8 * 1024 * 1024 {
                return Err(MeshError::new("frame_too_large", len.to_string()));
            }
            let mut buf = vec![0u8; len as usize];
            guard.0.read_exact(&mut buf).map_err(net)?;
            let reply = decode_frame(&buf)?;
            if reply.get("response") != Some(&Pb::Bool(true)) || reply.get("id") != Some(&Pb::U64(id)) {
                continue;
            }
            if let Some(Pb::Msg(e)) = reply.get("error") {
                let s = |k: &str| match e.get(k) {
                    Some(Pb::Str(s)) => s.clone(),
                    _ => String::new(),
                };
                return Err(MeshError::new(&s("code"), s("message")));
            }
            let Some(Pb::Bytes(p)) = reply.get("payload") else { return Err(MeshError::new("bad_message", "payload")) };
            return decode(def.response, p);
        }
    }

    pub fn put(&self, data: &[u8]) -> Result<String> {
        match self.call("PutBlock", &msg([("data", Pb::Bytes(data.to_vec()))]))?.get("cid") {
            Some(Pb::Str(c)) => Ok(c.clone()),
            _ => Err(MeshError::new("bad_message", "cid")),
        }
    }

    pub fn get(&self, cid: &str) -> Result<Option<Vec<u8>>> {
        match self.call("GetBlock", &msg([("cid", Pb::Str(cid.into()))])) {
            Ok(m) => match m.get("data") {
                Some(Pb::Bytes(b)) => Ok(Some(b.clone())),
                _ => Ok(None),
            },
            Err(e) if e.code == "not_found" => Ok(None),
            Err(e) => Err(e),
        }
    }
}
