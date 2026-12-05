use crate::core::*;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;

pub const DEFAULT_CHUNK_SIZE: usize = 256 * 1024;

pub trait BlockSource {
    /// Ok(None) when the block is missing.
    fn get(&self, cid: &str) -> Result<Option<Vec<u8>>>;
}
pub trait BlockSink {
    fn put(&self, data: &[u8]) -> Result<String>;
}

#[derive(Default)]
pub struct MemoryStore {
    pub blocks: RefCell<HashMap<String, Vec<u8>>>,
}

impl BlockSource for MemoryStore {
    fn get(&self, cid: &str) -> Result<Option<Vec<u8>>> {
        Ok(self.blocks.borrow().get(cid).cloned())
    }
}
impl BlockSink for MemoryStore {
    fn put(&self, data: &[u8]) -> Result<String> {
        let c = cid_of(data);
        self.blocks.borrow_mut().entry(c.clone()).or_insert_with(|| data.to_vec());
        Ok(c)
    }
}

#[derive(Default, Clone)]
pub struct FileOptions {
    pub chunk_size: Option<usize>,
    /// Seal chunks; nodes then hold only ciphertext.
    pub key: Option<[u8; 32]>,
    pub name: Option<String>,
    pub mime: Option<String>,
}

pub struct AddedFile {
    pub root: String,
    pub manifest: Value,
    pub blocks: Vec<String>,
}

pub fn add_file(sink: &dyn BlockSink, data: &[u8], o: &FileOptions) -> Result<AddedFile> {
    let size = o.chunk_size.unwrap_or(DEFAULT_CHUNK_SIZE);
    if size == 0 || size > 1024 * 1024 {
        return Err(MeshError::new("bad_chunk_size", size.to_string()));
    }
    let mut chunks = vec![];
    for part in data.chunks(size) {
        let block = match &o.key {
            Some(k) => seal(k, part, &[])?,
            None => part.to_vec(),
        };
        chunks.push(sink.put(&block)?);
    }
    let mut m = json!({"v": 1, "type": "file", "size": data.len(), "chunkSize": size, "chunks": chunks});
    let obj = m.as_object_mut().unwrap();
    if o.key.is_some() {
        obj.insert("encrypted".into(), Value::Bool(true));
    } else {
        if let Some(n) = &o.name {
            obj.insert("name".into(), Value::String(n.clone()));
        }
        if let Some(t) = &o.mime {
            obj.insert("mime".into(), Value::String(t.clone()));
        }
    }
    let root = sink.put(&canonical_bytes(&m))?;
    let mut blocks = vec![root.clone()];
    blocks.extend(chunks);
    Ok(AddedFile { root, manifest: m, blocks })
}

pub fn get_verified(src: &dyn BlockSource, cid: &str) -> Result<Vec<u8>> {
    let b = src.get(cid)?.ok_or_else(|| MeshError::new("not_found", cid))?;
    if cid_of(&b) != cid {
        return Err(MeshError::new("bad_hash", cid));
    }
    Ok(b)
}

pub fn read_file(src: &dyn BlockSource, root: &str, key: Option<&[u8; 32]>) -> Result<Vec<u8>> {
    let m: Value = serde_json::from_slice(&get_verified(src, root)?).map_err(|_| MeshError::new("bad_manifest", ""))?;
    if m["v"] != 1 || m["type"] != "file" {
        return Err(MeshError::new("bad_manifest", ""));
    }
    let encrypted = m["encrypted"] == true;
    if encrypted && key.is_none() {
        return Err(MeshError::new("key_required", "this file is encrypted"));
    }
    let mut out = vec![];
    for c in m["chunks"].as_array().ok_or_else(|| MeshError::new("bad_manifest", "chunks"))? {
        let c = c.as_str().filter(|c| is_cid(c)).ok_or_else(|| MeshError::new("bad_manifest", "chunk id"))?;
        let b = get_verified(src, c)?;
        out.extend(if encrypted { open(key.unwrap(), &b, &[])? } else { b });
    }
    if Some(out.len() as u64) != m["size"].as_u64() {
        return Err(MeshError::new("bad_size", ""));
    }
    Ok(out)
}

pub fn new_nonce() -> String {
    let mut b = [0u8; 16];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut b);
    b64url(&b)
}

pub fn answer_challenge(block: &[u8], nonce: &str) -> String {
    let mut d = from_b64url(nonce).unwrap_or_default();
    d.extend_from_slice(block);
    b64url(&sha256(&d))
}
