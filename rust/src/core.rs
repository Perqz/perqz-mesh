use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::RngCore;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::fmt;

/// Every error carries a stable code shared by all Perqz Mesh implementations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MeshError {
    pub code: String,
    pub message: String,
}

impl MeshError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        MeshError { code: code.into(), message: message.into() }
    }
}

impl fmt::Display for MeshError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.message.is_empty() {
            write!(f, "{}", self.code)
        } else {
            write!(f, "{}: {}", self.code, self.message)
        }
    }
}

impl std::error::Error for MeshError {}

pub type Result<T> = std::result::Result<T, MeshError>;

pub fn b64url(b: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(b)
}

pub fn from_b64url(s: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).map_err(|_| MeshError::new("bad_base64", s))
}

pub fn base32(b: &[u8]) -> String {
    data_encoding::BASE32_NOPAD.encode(b).to_ascii_lowercase()
}

pub fn base32_decode(s: &str) -> Result<Vec<u8>> {
    data_encoding::BASE32_NOPAD.decode(s.to_ascii_uppercase().as_bytes()).map_err(|_| MeshError::new("bad_base32", s))
}

pub fn sha256(b: &[u8]) -> Vec<u8> {
    Sha256::digest(b).to_vec()
}

pub fn cid_of(b: &[u8]) -> String {
    format!("pm1{}", base32(&sha256(b)))
}

pub fn is_cid(s: &str) -> bool {
    s.len() == 55 && s.starts_with("pm1") && s[3..].bytes().all(|c| c.is_ascii_lowercase() || (b'2'..=b'7').contains(&c))
}

// ---- canonical JSON (spec 3) ----

fn write_string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn utf16_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn write_value(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                out.push_str(&i.to_string())
            } else if let Some(u) = n.as_u64() {
                out.push_str(&u.to_string())
            } else {
                let f = n.as_f64().unwrap_or(0.0);
                if f.fract() == 0.0 && f.abs() < 1e21 {
                    out.push_str(&format!("{}", f as i64))
                } else {
                    out.push_str(&n.to_string())
                }
            }
        }
        Value::String(s) => write_string(out, s),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_value(out, x);
            }
            out.push(']');
        }
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort_by(|a, b| utf16_cmp(a, b));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_string(out, k);
                out.push(':');
                write_value(out, &m[*k]);
            }
            out.push('}');
        }
    }
}

pub fn canonical_json(v: &Value) -> String {
    let mut s = String::new();
    write_value(&mut s, v);
    s
}

pub fn canonical_bytes(v: &Value) -> Vec<u8> {
    canonical_json(v).into_bytes()
}

// ---- identities (spec 4) ----

const PKCS8_PREFIX: [u8; 16] = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

#[derive(Clone)]
pub struct Identity {
    key: SigningKey,
}

impl Identity {
    pub fn generate() -> Self {
        Identity { key: SigningKey::generate(&mut rand::rngs::OsRng) }
    }
    pub fn from_seed(seed: &[u8; 32]) -> Self {
        Identity { key: SigningKey::from_bytes(seed) }
    }
    /// The reference implementation's private-key format: base64url PKCS#8 DER.
    pub fn from_pkcs8(b64: &str) -> Result<Self> {
        let der = from_b64url(b64)?;
        if der.len() != 48 || der[..16] != PKCS8_PREFIX {
            return Err(MeshError::new("bad_key", "not an ed25519 PKCS#8 key"));
        }
        let mut seed = [0u8; 32];
        seed.copy_from_slice(&der[16..]);
        Ok(Self::from_seed(&seed))
    }
    pub fn public_key(&self) -> String {
        b64url(self.key.verifying_key().as_bytes())
    }
    pub fn pkcs8(&self) -> String {
        let mut v = PKCS8_PREFIX.to_vec();
        v.extend_from_slice(&self.key.to_bytes());
        b64url(&v)
    }
    pub fn sign(&self, data: &[u8]) -> String {
        b64url(&self.key.sign(data).to_bytes())
    }
}

pub fn node_id_of(public_key: &str) -> String {
    let raw = from_b64url(public_key).unwrap_or_default();
    format!("pmn{}", base32(&sha256(&raw)[..16]))
}

pub fn verify_bytes(public_key: &str, data: &[u8], sig: &str) -> bool {
    let (Ok(raw), Ok(s)) = (from_b64url(public_key), from_b64url(sig)) else { return false };
    let (Ok(raw), Ok(s)) = (<[u8; 32]>::try_from(raw.as_slice()), <[u8; 64]>::try_from(s.as_slice())) else { return false };
    match VerifyingKey::from_bytes(&raw) {
        Ok(k) => k.verify(data, &Signature::from_bytes(&s)).is_ok(),
        Err(_) => false,
    }
}

/// Sets `signer` and adds `sig` over the canonical JSON of the rest.
pub fn sign_object(id: &Identity, obj: &Map<String, Value>) -> Map<String, Value> {
    let mut body = obj.clone();
    body.remove("sig");
    body.insert("signer".into(), Value::String(id.public_key()));
    let sig = id.sign(&canonical_bytes(&Value::Object(body.clone())));
    body.insert("sig".into(), Value::String(sig));
    body
}

pub fn verify_object(obj: &Value) -> bool {
    let Some(m) = obj.as_object() else { return false };
    let (Some(Value::String(sig)), Some(Value::String(signer))) = (m.get("sig"), m.get("signer")) else { return false };
    let mut rest = m.clone();
    rest.remove("sig");
    verify_bytes(signer, &canonical_bytes(&Value::Object(rest)), sig)
}

// ---- sealing (spec 5) ----

pub fn random_key() -> [u8; 32] {
    let mut k = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut k);
    k
}

fn cipher(key: &[u8]) -> Result<Aes256Gcm> {
    Aes256Gcm::new_from_slice(key).map_err(|_| MeshError::new("bad_key", "key must be 32 bytes"))
}

/// AES-256-GCM: iv(12) | ciphertext | tag(16).
pub fn seal(key: &[u8], plaintext: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    let mut iv = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut iv);
    let ct = cipher(key)?
        .encrypt(Nonce::from_slice(&iv), Payload { msg: plaintext, aad })
        .map_err(|_| MeshError::new("seal_failed", ""))?;
    let mut out = iv.to_vec();
    out.extend(ct);
    Ok(out)
}

pub fn open(key: &[u8], sealed: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    if sealed.len() < 28 {
        return Err(MeshError::new("decrypt_failed", "too short"));
    }
    cipher(key)?
        .decrypt(Nonce::from_slice(&sealed[..12]), Payload { msg: &sealed[12..], aad })
        .map_err(|_| MeshError::new("decrypt_failed", "wrong key or tampered data"))
}
