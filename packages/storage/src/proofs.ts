import { randomBytes, timingSafeEqual } from "node:crypto";
import { b64url, concatBytes, fromB64url, sha256 } from "@perqz/mesh-core";
import type { BlockSource } from "./store.js";

/**
 * Proof of storage by spot check: the checker sends a block ID and a fresh nonce; only a node that holds the
 * block can return sha256(nonce | block). A checker that will not keep the data precomputes challenges first.
 */
export interface Challenge {
  cid: string;
  nonce: string;
}
export interface PreparedChallenge extends Challenge {
  expected: string;
}

export function newChallenge(cid: string): Challenge {
  return { cid, nonce: b64url(randomBytes(16)) };
}

export function answerChallenge(block: Uint8Array, challenge: Challenge): string {
  return b64url(sha256(concatBytes([fromB64url(challenge.nonce), block])));
}

export async function respondToChallenge(source: BlockSource, challenge: Challenge): Promise<string | null> {
  const block = await source.get(challenge.cid);
  return block ? answerChallenge(block, challenge) : null;
}

/** Make `count` one-time challenges for a block you hold now, to check other nodes later without it. */
export function prepareChallenges(cid: string, block: Uint8Array, count: number): PreparedChallenge[] {
  return Array.from({ length: count }, () => {
    const c = newChallenge(cid);
    return { ...c, expected: answerChallenge(block, c) };
  });
}

export function checkAnswer(expected: string, answer: string | null | undefined): boolean {
  if (typeof answer !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(answer);
  return a.length === b.length && timingSafeEqual(a, b);
}
