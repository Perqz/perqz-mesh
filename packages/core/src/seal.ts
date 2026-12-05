import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { MeshError } from "./errors.js";

/** A fresh 256-bit symmetric key. */
export function randomKey(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

const IV = 12;
const TAG = 16;

/** AES-256-GCM. Output: iv (12) | ciphertext | tag (16). A new random IV every call. */
export function seal(key: Uint8Array, plaintext: Uint8Array, aad?: Uint8Array): Uint8Array {
  if (key.length !== 32) throw new MeshError("bad_key", "key must be 32 bytes");
  const iv = randomBytes(IV);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad) cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return new Uint8Array(Buffer.concat([iv, body, cipher.getAuthTag()]));
}

export function open(key: Uint8Array, sealed: Uint8Array, aad?: Uint8Array): Uint8Array {
  if (key.length !== 32) throw new MeshError("bad_key", "key must be 32 bytes");
  if (sealed.length < IV + TAG) throw new MeshError("decrypt_failed", "sealed data too short");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, IV));
    if (aad) decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG));
    return new Uint8Array(Buffer.concat([decipher.update(sealed.subarray(IV, sealed.length - TAG)), decipher.final()]));
  } catch {
    throw new MeshError("decrypt_failed", "wrong key or tampered data");
  }
}
