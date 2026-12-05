import { createHash } from "node:crypto";
import { MeshError } from "./errors.js";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** RFC 4648 base32, lowercase, no padding. */
export function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Uint8Array {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new MeshError("bad_base32", `unexpected character ${JSON.stringify(ch)}`);
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(data).digest());
}

/** Prefix of every Perqz Mesh content ID: "pm" + format version 1 (sha-256, raw bytes). */
export const CID_PREFIX = "pm1";
const CID_RE = /^pm1[a-z2-7]{52}$/;

/** Content ID of some bytes: the same bytes give the same ID on every machine. */
export function cidOf(data: Uint8Array): string {
  return CID_PREFIX + base32(sha256(data));
}

export function isCid(value: unknown): value is string {
  return typeof value === "string" && CID_RE.test(value);
}

export function verifyCid(cid: string, data: Uint8Array): boolean {
  return isCid(cid) && cidOf(data) === cid;
}

export function assertCid(value: unknown, what = "cid"): asserts value is string {
  if (!isCid(value)) throw new MeshError("bad_cid", `${what} is not a Perqz Mesh content ID`);
}
