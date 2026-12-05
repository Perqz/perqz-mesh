import { MeshError } from "@perqz/mesh-core";

/**
 * A minimal proto3 encoder/decoder driven by small schemas (no code generation, no dependencies).
 * Supports the field types the Perqz Mesh wire protocol uses. Unknown fields are skipped when decoding.
 */
export type FieldType = "string" | "bytes" | "uint64" | "int64" | "uint32" | "bool" | "message";
export interface Field {
  no: number;
  name: string;
  type: FieldType;
  repeated?: boolean;
  message?: Schema;
}
export type Schema = readonly Field[];
export type Msg = Record<string, unknown>;

const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true });
const MASK64 = (1n << 64n) - 1n;

class Writer {
  private parts: number[] = [];
  private chunks: Uint8Array[] = [];
  varint(v: bigint) {
    let x = v & MASK64;
    while (x > 0x7fn) {
      this.parts.push(Number(x & 0x7fn) | 0x80);
      x >>= 7n;
    }
    this.parts.push(Number(x));
  }
  bytes(b: Uint8Array) {
    this.varint(BigInt(b.length));
    this.flush();
    this.chunks.push(b);
  }
  private flush() {
    if (this.parts.length) {
      this.chunks.push(Uint8Array.from(this.parts));
      this.parts = [];
    }
  }
  finish(): Uint8Array {
    this.flush();
    const out = new Uint8Array(this.chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

const isDefault = (f: Field, v: unknown) =>
  v === undefined ||
  v === null ||
  (f.type === "string" && v === "") ||
  (f.type === "bytes" && (v as Uint8Array).length === 0) ||
  (f.type === "bool" && v === false) ||
  ((f.type === "uint64" || f.type === "int64" || f.type === "uint32") && Number(v) === 0);

function writeValue(w: Writer, f: Field, v: unknown) {
  switch (f.type) {
    case "string":
      w.varint(BigInt((f.no << 3) | 2));
      w.bytes(te.encode(String(v)));
      return;
    case "bytes":
      w.varint(BigInt((f.no << 3) | 2));
      w.bytes(v as Uint8Array);
      return;
    case "message":
      w.varint(BigInt((f.no << 3) | 2));
      w.bytes(encodeMessage(f.message!, v as Msg));
      return;
    case "bool":
      w.varint(BigInt(f.no << 3));
      w.varint(v ? 1n : 0n);
      return;
    default: {
      const n = typeof v === "bigint" ? v : BigInt(Math.trunc(Number(v)));
      if (f.type !== "int64" && n < 0n) throw new MeshError("bad_message", `${f.name} must not be negative`);
      w.varint(BigInt(f.no << 3));
      w.varint(n);
    }
  }
}

export function encodeMessage(schema: Schema, msg: Msg): Uint8Array {
  const w = new Writer();
  for (const f of schema) {
    const v = msg[f.name];
    if (f.repeated) {
      for (const item of (v as unknown[] | undefined) ?? []) writeValue(w, f, item);
    } else if (f.type === "message" ? v !== undefined && v !== null : !isDefault(f, v)) {
      writeValue(w, f, v);
    }
  }
  return w.finish();
}

function defaults(schema: Schema): Msg {
  const out: Msg = {};
  for (const f of schema) {
    if (f.repeated) out[f.name] = [];
    else if (f.type === "string") out[f.name] = "";
    else if (f.type === "bytes") out[f.name] = new Uint8Array(0);
    else if (f.type === "bool") out[f.name] = false;
    else if (f.type !== "message") out[f.name] = 0;
  }
  return out;
}

export function decodeMessage(schema: Schema, buf: Uint8Array): Msg {
  const out = defaults(schema);
  const byNo = new Map(schema.map((f) => [f.no, f]));
  let at = 0;
  const varint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const b = buf[at++];
      if (b === undefined) throw new MeshError("bad_message", "truncated varint");
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
      shift += 7n;
      if (shift > 63n) throw new MeshError("bad_message", "varint too long");
    }
  };
  const lengthDelimited = () => {
    const len = Number(varint());
    if (at + len > buf.length) throw new MeshError("bad_message", "truncated field");
    const b = buf.subarray(at, at + len);
    at += len;
    return b;
  };
  while (at < buf.length) {
    const key = Number(varint());
    const no = key >>> 3;
    const wire = key & 7;
    const f = byNo.get(no);
    let value: unknown;
    if (wire === 0) {
      const n = varint();
      if (!f) continue;
      if (f.type === "bool") value = n !== 0n;
      else if (f.type === "int64") value = Number(BigInt.asIntN(64, n));
      else value = Number(n);
    } else if (wire === 2) {
      const b = lengthDelimited();
      if (!f) continue;
      if (f.type === "string") value = td.decode(b);
      else if (f.type === "bytes") value = b.slice();
      else if (f.type === "message") value = decodeMessage(f.message!, b);
      else throw new MeshError("bad_message", `field ${f.name}: unexpected wire type 2`);
    } else if (wire === 1) {
      at += 8;
      continue;
    } else if (wire === 5) {
      at += 4;
      continue;
    } else {
      throw new MeshError("bad_message", `unsupported wire type ${wire}`);
    }
    if (f.repeated) (out[f.name] as unknown[]).push(value);
    else out[f.name] = value;
  }
  if (at !== buf.length) throw new MeshError("bad_message", "trailing bytes");
  return out;
}

/** Unsigned LEB128 length prefix, used to delimit frames on byte streams (TCP). */
export function encodeUvarint(n: number): Uint8Array {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return Uint8Array.from(out);
}
