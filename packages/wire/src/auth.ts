import { createHash } from "node:crypto";
import { type Identity, isPublicKey, signBytes, utf8, verifyBytes } from "@perqz/mesh-core";

/** Requests that change a node are signed: method, path, time and body hash. */
export const AUTH_WINDOW_MS = 5 * 60 * 1000;

const bodyHash = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");
export const requestMessage = (method: string, path: string, ts: string, body: Uint8Array) =>
  utf8(`pm-req:1\n${method.toUpperCase()}\n${path}\n${ts}\n${bodyHash(body)}`);

export function signRequest(identity: Identity, method: string, path: string, body: Uint8Array, now = Date.now()): Record<string, string> {
  const ts = String(now);
  return { "x-pm-key": identity.publicKey, "x-pm-ts": ts, "x-pm-sig": signBytes(identity, requestMessage(method, path, ts, body)) };
}

/** Returns the caller's public key when the signature is valid and fresh, else null. */
export function verifyRequest(
  headers: Record<string, string | string[] | undefined>,
  method: string,
  path: string,
  body: Uint8Array,
  now = Date.now(),
): string | null {
  const key = headers["x-pm-key"];
  const ts = headers["x-pm-ts"];
  const sig = headers["x-pm-sig"];
  if (typeof key !== "string" || typeof ts !== "string" || typeof sig !== "string" || !isPublicKey(key)) return null;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(now - t) > AUTH_WINDOW_MS) return null;
  return verifyBytes(key, requestMessage(method, path, ts, body), sig) ? key : null;
}
