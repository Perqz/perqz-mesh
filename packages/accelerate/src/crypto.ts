import {
  type HybridKemKeyPair,
  type HybridKemPublicKey,
  open,
  openForRecipient,
  type PqcKemProvider,
  seal,
  type SealedEnvelope,
  sealForRecipient,
  utf8,
} from "@perqz/mesh-core";

function accelAad(jobId: string): Uint8Array {
  return utf8(`pm-accel-1:${jobId}`);
}

/** Seals an accelerated-job input or output with AES-256-GCM bound to `pm-accel-1:<jobId>`. */
export function sealAccelPayload(key: Uint8Array, plaintext: Uint8Array, jobId: string): Uint8Array {
  return seal(key, plaintext, accelAad(jobId));
}

/** Opens a sealed accelerated-job input or output, verifying the `pm-accel-1:<jobId>` AAD. */
export function openAccelPayload(key: Uint8Array, sealed: Uint8Array, jobId: string): Uint8Array {
  return open(key, sealed, accelAad(jobId));
}

/** Seals a pm-accel-1 payload directly to a node's X25519 (+ optional ML-KEM-768) public key. */
export function sealAccelPayloadForNode(
  recipient: HybridKemPublicKey,
  plaintext: Uint8Array,
  jobId: string,
  pqc?: PqcKemProvider,
): SealedEnvelope {
  return sealForRecipient(recipient, plaintext, accelAad(jobId), pqc);
}

/** Opens a SealedEnvelope inside the target node using its hybrid KEM key pair. */
export function openAccelPayloadForNode(
  keyPair: HybridKemKeyPair,
  envelope: SealedEnvelope,
  jobId: string,
  pqc?: PqcKemProvider,
): Uint8Array {
  return openForRecipient(keyPair, envelope, accelAad(jobId), pqc);
}
