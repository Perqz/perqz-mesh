import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from "node:crypto";
import { b64url, canonicalBytes, fromB64url, utf8 } from "./bytes.js";
import { MeshError } from "./errors.js";
import { type Identity, type Signed, signObject, verifyObject } from "./identity.js";
import { open, seal } from "./seal.js";

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

export interface HybridKemPublicKey {
  v: 1;
  x25519: string; // raw 32-byte X25519 public key, base64url
  mlKem768?: string; // optional ML-KEM-768 encapsulation key, base64url
}

export interface HybridKemKeyPair {
  publicKey: HybridKemPublicKey;
  x25519PrivateKey: string; // PKCS#8 DER, base64url
  mlKem768PrivateKey?: string; // optional ML-KEM-768 decapsulation key, base64url
}

export interface HybridKemCapsule {
  v: 1;
  alg: "x25519-hkdf-sha256" | "x25519+ml-kem-768";
  ephemeralX25519: string;
  mlKemCiphertext?: string;
}

export interface SealedEnvelope {
  v: 1;
  capsule: HybridKemCapsule;
  sealed: string; // base64url AES-256-GCM (iv | ciphertext | tag)
}

/** Pluggable FIPS 203 ML-KEM-768 provider (zero-dep by default; inject liboqs/noble/OpenSSL3.5). */
export interface PqcKemProvider {
  encapsulate(ekB64Url: string): { sharedSecret: Uint8Array; ciphertextB64Url: string };
  decapsulate(dkB64Url: string, ctB64Url: string): Uint8Array;
}

/** Pluggable FIPS 204 ML-DSA-65 provider for dual classical+PQC signatures. */
export interface PqcSignProvider {
  alg: string; // e.g. "ml-dsa-65"
  publicKey: string;
  sign(data: Uint8Array): string;
  verify(publicKey: string, data: Uint8Array, sig: string): boolean;
}

export type HybridSigned<T> = Signed<T> & {
  pqAlg?: string;
  pqSigner?: string;
  pqSig?: string;
};

export function generateHybridKemKeyPair(mlKem?: { publicKey: string; privateKey: string }): HybridKemKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  return {
    publicKey: {
      v: 1,
      x25519: b64url(spki.subarray(spki.length - 32)),
      ...(mlKem ? { mlKem768: mlKem.publicKey } : {}),
    },
    x25519PrivateKey: b64url(privateKey.export({ format: "der", type: "pkcs8" })),
    ...(mlKem ? { mlKem768PrivateKey: mlKem.privateKey } : {}),
  };
}

function x25519Shared(privateKeyPkcs8B64Url: string, peerRawPubB64Url: string): Uint8Array {
  const raw = Buffer.from(peerRawPubB64Url, "base64url");
  if (raw.length !== 32) throw new MeshError("bad_key", "expected 32-byte X25519 public key");
  const priv = createPrivateKey({ key: Buffer.from(privateKeyPkcs8B64Url, "base64url"), format: "der", type: "pkcs8" });
  const pub = createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
  return new Uint8Array(diffieHellman({ privateKey: priv, publicKey: pub }));
}

function deriveHybridKey(x25519Secret: Uint8Array, mlKemSecret?: Uint8Array, info = "pm-hybrid-kem:1"): Uint8Array {
  const ikm = mlKemSecret ? Buffer.concat([x25519Secret, mlKemSecret]) : Buffer.from(x25519Secret);
  return new Uint8Array(hkdfSync("sha256", ikm, new Uint8Array(0), utf8(info), 32));
}

export function hybridEncapsulate(
  recipient: HybridKemPublicKey,
  pqc?: PqcKemProvider,
): { sharedKey: Uint8Array; capsule: HybridKemCapsule } {
  const eph = generateHybridKemKeyPair();
  const xSecret = x25519Shared(eph.x25519PrivateKey, recipient.x25519);
  if (recipient.mlKem768 && pqc) {
    const pq = pqc.encapsulate(recipient.mlKem768);
    return {
      sharedKey: deriveHybridKey(xSecret, pq.sharedSecret),
      capsule: {
        v: 1,
        alg: "x25519+ml-kem-768",
        ephemeralX25519: eph.publicKey.x25519,
        mlKemCiphertext: pq.ciphertextB64Url,
      },
    };
  }
  return {
    sharedKey: deriveHybridKey(xSecret),
    capsule: {
      v: 1,
      alg: "x25519-hkdf-sha256",
      ephemeralX25519: eph.publicKey.x25519,
    },
  };
}

export function hybridDecapsulate(
  keyPair: HybridKemKeyPair,
  capsule: HybridKemCapsule,
  pqc?: PqcKemProvider,
): Uint8Array {
  const xSecret = x25519Shared(keyPair.x25519PrivateKey, capsule.ephemeralX25519);
  if (capsule.alg === "x25519+ml-kem-768") {
    if (!pqc || !keyPair.mlKem768PrivateKey || !capsule.mlKemCiphertext) {
      throw new MeshError("pqc_unavailable", "ML-KEM-768 provider and private key are required for hybrid capsule");
    }
    const pqSecret = pqc.decapsulate(keyPair.mlKem768PrivateKey, capsule.mlKemCiphertext);
    return deriveHybridKey(xSecret, pqSecret);
  }
  return deriveHybridKey(xSecret);
}

/** Seals plaintext for a recipient's X25519 (+ optional ML-KEM-768) public key using AES-256-GCM. */
export function sealForRecipient(
  recipient: HybridKemPublicKey,
  plaintext: Uint8Array,
  aad?: Uint8Array,
  pqc?: PqcKemProvider,
): SealedEnvelope {
  const { sharedKey, capsule } = hybridEncapsulate(recipient, pqc);
  const sealed = seal(sharedKey, plaintext, aad);
  return { v: 1, capsule, sealed: b64url(sealed) };
}

/** Opens a SealedEnvelope using the recipient's key pair (+ optional ML-KEM-768 provider). */
export function openForRecipient(
  keyPair: HybridKemKeyPair,
  envelope: SealedEnvelope,
  aad?: Uint8Array,
  pqc?: PqcKemProvider,
): Uint8Array {
  const sharedKey = hybridDecapsulate(keyPair, envelope.capsule, pqc);
  return open(sharedKey, fromB64url(envelope.sealed), aad);
}

/** Signs an object with Ed25519 and optionally attaches a post-quantum (e.g. ML-DSA-65) signature. */
export function signObjectHybrid<T extends object>(
  identity: Identity,
  value: T,
  pqc?: PqcSignProvider,
): HybridSigned<T> {
  const classical = signObject(identity, value);
  if (!pqc) return classical;
  const withPqMeta = { ...classical, pqAlg: pqc.alg, pqSigner: pqc.publicKey };
  return { ...withPqMeta, pqSig: pqc.sign(canonicalBytes(withPqMeta)) };
}

/** Verifies Ed25519 (always) and the PQC signature when `pqSig` is present. */
export function verifyObjectHybrid(value: unknown, pqc?: Pick<PqcSignProvider, "verify">): boolean {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.pqSig === "string") {
    if (!pqc || typeof v.pqSigner !== "string" || typeof v.pqAlg !== "string") return false;
    const { pqSig, ...restForPq } = v;
    if (!pqc.verify(v.pqSigner, canonicalBytes(restForPq), pqSig)) return false;
    const { pqAlg: _a, pqSigner: _s, ...classicalObj } = restForPq;
    return verifyObject(classicalObj);
  }
  return verifyObject(value);
}
