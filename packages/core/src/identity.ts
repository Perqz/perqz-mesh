import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { b64url, canonicalBytes, fromB64url } from "./bytes.js";
import { base32, sha256 } from "./cid.js";

/** An ed25519 key pair. `publicKey` is the raw 32-byte key, `privateKey` PKCS#8 DER; both base64url. */
export interface Identity {
  publicKey: string;
  privateKey: string;
}

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function generateIdentity(): Identity {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  return {
    publicKey: b64url(spki.subarray(spki.length - 32)),
    privateKey: b64url(privateKey.export({ format: "der", type: "pkcs8" })),
  };
}

/** Short, stable node ID derived from a public key ("pmn" + 26 base32 chars). */
export function nodeIdOf(publicKey: string): string {
  return "pmn" + base32(sha256(fromB64url(publicKey)).subarray(0, 16));
}

export function isPublicKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function signBytes(identity: Identity, data: Uint8Array): string {
  const key = createPrivateKey({ key: Buffer.from(identity.privateKey, "base64url"), format: "der", type: "pkcs8" });
  return b64url(sign(null, data, key));
}

export function verifyBytes(publicKey: string, data: Uint8Array, signature: string): boolean {
  try {
    const raw = Buffer.from(publicKey, "base64url");
    if (raw.length !== 32) return false;
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
    return verify(null, data, key, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

export type Signed<T> = T & { signer: string; sig: string };

/** Adds `signer` and a signature over the canonical JSON of everything else. */
export function signObject<T extends object>(identity: Identity, value: T): Signed<T> {
  const body = { ...value, signer: identity.publicKey };
  return { ...body, sig: signBytes(identity, canonicalBytes(body)) };
}

export function verifyObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { sig, ...rest } = value as { sig?: unknown; signer?: unknown };
  if (typeof sig !== "string" || !isPublicKey(rest.signer)) return false;
  return verifyBytes(rest.signer, canonicalBytes(rest), sig);
}
