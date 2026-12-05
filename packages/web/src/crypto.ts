import { b64url, base32, canonicalBytes, fromB64url } from "./bytes.js";
import { MeshError } from "./errors.js";

/**
 * Browser crypto for Perqz Mesh, on the Web Crypto API. Every function that signs, verifies, hashes or
 * seals is async (Web Crypto is async), but the bytes and signatures are identical to the Node core, so
 * a browser and a server agree on every content ID, signature and sealed block.
 */

const subtle = (): SubtleCrypto => {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c?.subtle) throw new MeshError("no_webcrypto", "this runtime has no Web Crypto API (needs HTTPS or a modern runtime)");
  return c.subtle;
};

const getRandom = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  (globalThis as { crypto: Crypto }).crypto.getRandomValues(b);
  return b;
};

/** A Uint8Array IS a valid BufferSource at runtime; this satisfies TS's ArrayBuffer-exact typing. */
const src = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest("SHA-256", src(data)));
}

export const CID_PREFIX = "pm1";
const CID_RE = /^pm1[a-z2-7]{52}$/;

export async function cidOf(data: Uint8Array): Promise<string> {
  return CID_PREFIX + base32(await sha256(data));
}

export function isCid(value: unknown): value is string {
  return typeof value === "string" && CID_RE.test(value);
}

export async function verifyCid(cid: string, data: Uint8Array): Promise<boolean> {
  return isCid(cid) && (await cidOf(data)) === cid;
}

// --- sealing: AES-256-GCM, iv (12) | ciphertext+tag ---

export const randomKey = (): Uint8Array => getRandom(32);

async function aesKey(key: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  if (key.length !== 32) throw new MeshError("bad_key", "key must be 32 bytes");
  return subtle().importKey("raw", src(key), "AES-GCM", false, [usage]);
}

export async function seal(key: Uint8Array, plaintext: Uint8Array, aad?: Uint8Array): Promise<Uint8Array> {
  const iv = getRandom(12);
  const params: AesGcmParams = { name: "AES-GCM", iv: src(iv) };
  if (aad) params.additionalData = src(aad);
  const ct = new Uint8Array(await subtle().encrypt(params, await aesKey(key, "encrypt"), src(plaintext)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return out;
}

export async function open(key: Uint8Array, sealed: Uint8Array, aad?: Uint8Array): Promise<Uint8Array> {
  if (sealed.length < 12 + 16) throw new MeshError("decrypt_failed", "sealed data too short");
  const params: AesGcmParams = { name: "AES-GCM", iv: src(sealed.subarray(0, 12)) };
  if (aad) params.additionalData = src(aad);
  try {
    return new Uint8Array(await subtle().decrypt(params, await aesKey(key, "decrypt"), src(sealed.subarray(12))));
  } catch {
    throw new MeshError("decrypt_failed", "wrong key, data or context");
  }
}

// --- identities: ed25519 ---

export interface Identity {
  /** raw 32-byte public key, base64url */
  publicKey: string;
  /** PKCS#8 DER private key, base64url */
  privateKey: string;
}

const PKCS8_PREFIX = fromB64url("MC4CAQAwBQYDK2VwBCIEIA"); // 302e020100300506032b657004220420
const SPKI_PREFIX = fromB64url("MCowBQYDK2VwAyEA"); // 302a300506032b6570032100

export async function generateIdentity(): Promise<Identity> {
  const pair = (await subtle().generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await subtle().exportKey("pkcs8", pair.privateKey));
  const raw = new Uint8Array(await subtle().exportKey("raw", pair.publicKey));
  return { publicKey: b64url(raw), privateKey: b64url(pkcs8) };
}

/** Build an identity from a 32-byte seed (matches the Node core and every other language). */
export async function identityFromSeed(seed: Uint8Array): Promise<Identity> {
  if (seed.length !== 32) throw new MeshError("bad_key", "seed must be 32 bytes");
  const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + 32);
  pkcs8.set(PKCS8_PREFIX, 0);
  pkcs8.set(seed, PKCS8_PREFIX.length);
  const priv = await subtle().importKey("pkcs8", src(pkcs8), "Ed25519", true, ["sign"]);
  const jwk = (await subtle().exportKey("jwk", priv)) as JsonWebKey;
  const raw = fromB64url(jwk.x ?? "");
  return { publicKey: b64url(raw), privateKey: b64url(pkcs8) };
}

export async function nodeIdOf(publicKey: string): Promise<string> {
  return "pmn" + base32((await sha256(fromB64url(publicKey))).subarray(0, 16));
}

export function isPublicKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export async function signBytes(identity: Identity, data: Uint8Array): Promise<string> {
  const key = await subtle().importKey("pkcs8", src(fromB64url(identity.privateKey)), "Ed25519", false, ["sign"]);
  return b64url(new Uint8Array(await subtle().sign("Ed25519", key, src(data))));
}

export async function verifyBytes(publicKey: string, data: Uint8Array, signature: string): Promise<boolean> {
  try {
    const raw = fromB64url(publicKey);
    if (raw.length !== 32) return false;
    const spki = new Uint8Array(SPKI_PREFIX.length + 32);
    spki.set(SPKI_PREFIX, 0);
    spki.set(raw, SPKI_PREFIX.length);
    const key = await subtle().importKey("spki", src(spki), "Ed25519", false, ["verify"]);
    return subtle().verify("Ed25519", key, src(fromB64url(signature)), src(data));
  } catch {
    return false;
  }
}

export type Signed<T> = T & { signer: string; sig: string };

export async function signObject<T extends object>(identity: Identity, value: T): Promise<Signed<T>> {
  const body = { ...value, signer: identity.publicKey };
  return { ...body, sig: await signBytes(identity, canonicalBytes(body)) };
}

export async function verifyObject(value: unknown): Promise<boolean> {
  if (typeof value !== "object" || value === null) return false;
  const { sig, ...rest } = value as { sig?: unknown; signer?: unknown };
  if (typeof sig !== "string" || !isPublicKey(rest.signer)) return false;
  return verifyBytes(rest.signer, canonicalBytes(rest), sig);
}
