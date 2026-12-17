import { open, seal, utf8 } from "@perqz/mesh-core";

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
