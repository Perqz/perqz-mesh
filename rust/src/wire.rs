//! Protobuf codec for mesh.proto without generated code (spec 11).
use crate::core::*;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub enum Pb {
    Str(String),
    Bytes(Vec<u8>),
    U64(u64),
    I64(i64),
    Bool(bool),
    Msg(Message),
    List(Vec<Pb>),
}
pub type Message = BTreeMap<String, Pb>;

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Str,
    Bytes,
    U64,
    I64,
    U32,
    Bool,
    Auth,
    Error,
}
pub struct Field {
    pub no: u32,
    pub name: &'static str,
    pub kind: Kind,
    pub repeated: bool,
}
const fn f(no: u32, name: &'static str, kind: Kind) -> Field {
    Field { no, name, kind, repeated: false }
}
const fn r(no: u32, name: &'static str, kind: Kind) -> Field {
    Field { no, name, kind, repeated: true }
}

pub const AUTH: &[Field] = &[f(1, "key", Kind::Str), f(2, "ts", Kind::I64), f(3, "sig", Kind::Str)];
pub const ERROR: &[Field] = &[f(1, "code", Kind::Str), f(2, "message", Kind::Str)];
pub const FRAME: &[Field] = &[
    f(1, "id", Kind::U64),
    f(2, "method", Kind::Str),
    f(3, "payload", Kind::Bytes),
    f(4, "auth", Kind::Auth),
    f(5, "error", Kind::Error),
    f(6, "response", Kind::Bool),
];

pub struct MethodDef {
    pub request: &'static [Field],
    pub response: &'static [Field],
    pub write: bool,
}

use Kind::*;
const INFO_RES: &[Field] = &[
    f(1, "protocol", U32),
    f(2, "version", Str),
    f(3, "nodeId", Str),
    f(4, "publicKey", Str),
    f(5, "storage", Bool),
    f(6, "logs", Bool),
    f(7, "compute", Bool),
    f(8, "open", Bool),
];
const NONE: &[Field] = &[];
const PEERS_RES: &[Field] = &[r(1, "peers", Str)];
const GET_BLOCK_REQ: &[Field] = &[f(1, "cid", Str)];
const GET_BLOCK_RES: &[Field] = &[f(1, "data", Bytes)];
const PUT_BLOCK_REQ: &[Field] = &[f(1, "data", Bytes), f(2, "expectedCid", Str)];
const PUT_BLOCK_RES: &[Field] = &[f(1, "cid", Str)];
const CHALLENGE_REQ: &[Field] = &[f(1, "cid", Str), f(2, "nonce", Str)];
const CHALLENGE_RES: &[Field] = &[f(1, "answer", Str)];
const RUN_JOB_REQ: &[Field] = &[f(1, "specJson", Bytes)];
const RUN_JOB_RES: &[Field] = &[f(1, "resultJson", Bytes)];
const REGISTER_LOG_REQ: &[Field] = &[f(1, "genesisJson", Bytes)];
const REGISTER_LOG_RES: &[Field] = &[f(1, "log", Str)];
const GET_LOG_REQ: &[Field] = &[f(1, "log", Str)];
const GET_LOG_RES: &[Field] = &[f(1, "genesisJson", Bytes), f(2, "length", U64), f(3, "headJson", Bytes)];
const GET_ENTRIES_REQ: &[Field] = &[f(1, "log", Str), f(2, "since", U64)];
const GET_ENTRIES_RES: &[Field] = &[r(1, "entriesJson", Bytes)];
const APPEND_REQ: &[Field] = &[f(1, "log", Str), r(2, "entriesJson", Bytes)];
const APPEND_RES: &[Field] = &[f(1, "added", U64), f(2, "length", U64)];

pub fn method(name: &str) -> Option<MethodDef> {
    let (request, response, write) = match name {
        "Info" => (NONE, INFO_RES, false),
        "Peers" => (NONE, PEERS_RES, false),
        "GetBlock" => (GET_BLOCK_REQ, GET_BLOCK_RES, false),
        "PutBlock" => (PUT_BLOCK_REQ, PUT_BLOCK_RES, true),
        "Challenge" => (CHALLENGE_REQ, CHALLENGE_RES, false),
        "RunJob" => (RUN_JOB_REQ, RUN_JOB_RES, true),
        "RegisterLog" => (REGISTER_LOG_REQ, REGISTER_LOG_RES, true),
        "GetLog" => (GET_LOG_REQ, GET_LOG_RES, false),
        "GetEntries" => (GET_ENTRIES_REQ, GET_ENTRIES_RES, false),
        "AppendEntries" => (APPEND_REQ, APPEND_RES, false),
        _ => return None,
    };
    Some(MethodDef { request, response, write })
}

fn sub(kind: Kind) -> &'static [Field] {
    if kind == Kind::Auth {
        AUTH
    } else {
        ERROR
    }
}

pub fn put_uvarint(out: &mut Vec<u8>, mut n: u64) {
    while n > 0x7f {
        out.push((n as u8 & 0x7f) | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

fn put_value(out: &mut Vec<u8>, fd: &Field, v: &Pb) {
    match v {
        Pb::Str(s) => {
            put_uvarint(out, ((fd.no << 3) | 2) as u64);
            put_uvarint(out, s.len() as u64);
            out.extend_from_slice(s.as_bytes());
        }
        Pb::Bytes(b) => {
            put_uvarint(out, ((fd.no << 3) | 2) as u64);
            put_uvarint(out, b.len() as u64);
            out.extend_from_slice(b);
        }
        Pb::Msg(m) => {
            let b = encode(sub(fd.kind), m);
            put_uvarint(out, ((fd.no << 3) | 2) as u64);
            put_uvarint(out, b.len() as u64);
            out.extend(b);
        }
        Pb::Bool(b) => {
            put_uvarint(out, (fd.no << 3) as u64);
            out.push(*b as u8);
        }
        Pb::U64(n) => {
            put_uvarint(out, (fd.no << 3) as u64);
            put_uvarint(out, *n);
        }
        Pb::I64(n) => {
            put_uvarint(out, (fd.no << 3) as u64);
            put_uvarint(out, *n as u64);
        }
        Pb::List(_) => {}
    }
}

fn is_default(v: &Pb) -> bool {
    match v {
        Pb::Str(s) => s.is_empty(),
        Pb::Bytes(b) => b.is_empty(),
        Pb::U64(n) => *n == 0,
        Pb::I64(n) => *n == 0,
        Pb::Bool(b) => !b,
        Pb::Msg(_) => false,
        Pb::List(l) => l.is_empty(),
    }
}

pub fn encode(schema: &[Field], m: &Message) -> Vec<u8> {
    let mut out = vec![];
    for fd in schema {
        match m.get(fd.name) {
            Some(Pb::List(items)) if fd.repeated => items.iter().for_each(|x| put_value(&mut out, fd, x)),
            Some(v) if !is_default(v) => put_value(&mut out, fd, v),
            _ => {}
        }
    }
    out
}

pub fn decode(schema: &[Field], buf: &[u8]) -> Result<Message> {
    let mut m = Message::new();
    for fd in schema {
        let d = if fd.repeated {
            Pb::List(vec![])
        } else {
            match fd.kind {
                Kind::Str => Pb::Str(String::new()),
                Kind::Bytes => Pb::Bytes(vec![]),
                Kind::Bool => Pb::Bool(false),
                Kind::I64 => Pb::I64(0),
                Kind::U64 | Kind::U32 => Pb::U64(0),
                Kind::Auth | Kind::Error => continue,
            }
        };
        m.insert(fd.name.into(), d);
    }
    let mut i = 0;
    let varint = |i: &mut usize| -> Result<u64> {
        let (mut v, mut shift) = (0u64, 0);
        loop {
            let b = *buf.get(*i).ok_or_else(|| MeshError::new("bad_message", "truncated varint"))?;
            *i += 1;
            v |= ((b & 0x7f) as u64) << shift;
            if b & 0x80 == 0 {
                return Ok(v);
            }
            shift += 7;
            if shift > 63 {
                return Err(MeshError::new("bad_message", "varint too long"));
            }
        }
    };
    while i < buf.len() {
        let key = varint(&mut i)?;
        let (no, wire) = ((key >> 3) as u32, key & 7);
        let fd = schema.iter().find(|x| x.no == no);
        let v = match wire {
            0 => {
                let n = varint(&mut i)?;
                let Some(fd) = fd else { continue };
                match fd.kind {
                    Kind::Bool => Pb::Bool(n != 0),
                    Kind::I64 => Pb::I64(n as i64),
                    _ => Pb::U64(n),
                }
            }
            2 => {
                let len = varint(&mut i)? as usize;
                if i + len > buf.len() {
                    return Err(MeshError::new("bad_message", "truncated field"));
                }
                let b = &buf[i..i + len];
                i += len;
                let Some(fd) = fd else { continue };
                match fd.kind {
                    Kind::Str => Pb::Str(String::from_utf8(b.to_vec()).map_err(|_| MeshError::new("bad_message", "utf8"))?),
                    Kind::Bytes => Pb::Bytes(b.to_vec()),
                    Kind::Auth | Kind::Error => Pb::Msg(decode(sub(fd.kind), b)?),
                    _ => return Err(MeshError::new("bad_message", "unexpected wire type 2")),
                }
            }
            1 => {
                i += 8;
                continue;
            }
            5 => {
                i += 4;
                continue;
            }
            w => return Err(MeshError::new("bad_message", format!("wire type {w}"))),
        };
        let fd = fd.unwrap();
        if fd.repeated {
            if let Some(Pb::List(l)) = m.get_mut(fd.name) {
                l.push(v);
            }
        } else {
            m.insert(fd.name.into(), v);
        }
    }
    Ok(m)
}

pub fn encode_frame(m: &Message) -> Vec<u8> {
    encode(FRAME, m)
}
pub fn decode_frame(b: &[u8]) -> Result<Message> {
    decode(FRAME, b)
}

/// Helpers for building messages.
pub fn msg<const N: usize>(fields: [(&str, Pb); N]) -> Message {
    fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}
