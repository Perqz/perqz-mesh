import {
  b64url,
  canonicalBytes,
  cidOf,
  fromB64url,
  fromUtf8,
  type Identity,
  isCid,
  isPublicKey,
  MeshError,
  open,
  randomKey,
  seal,
  type Signed,
  signObject,
  utf8,
  verifyObject,
} from "@perqz/mesh-core";
import type { Op, Tables } from "./log.js";

/**
 * An OPTIONAL multi-writer log — a conflict-free (CRDT) variant for the cases where several devices or people
 * write to one dataset at once and cannot coordinate (a shared cart, a collaborative list). It is additive: the
 * single-writer {@link LogGenesis} log is unchanged and stays the default, because a single writer gives a total
 * order and the strongest tamper-evidence. Reach for a multi-writer log only when you actually need concurrent
 * writers.
 *
 * It keeps the same trust model as the single-writer log. Each authorized writer keeps its OWN hash-chain (so
 * each writer's entries are still ordered and tamper-evident), the set of writers is fixed in the genesis, all
 * writers seal with the same key (so a relay still holds only ciphertext), and the merged state is a
 * last-writer-wins register per key. The merge is deterministic — every replica holding the same entries
 * computes the same state, in any order — using the stamp `(ts, writer, seq)`. Wall-clock `ts` decides which
 * concurrent write wins semantically; a skewed clock changes only *which* write wins, never whether replicas
 * converge.
 */
export interface MultiLogGenesis {
  v: 1;
  type: "pm-mlog";
  name: string;
  /** The public keys allowed to append, sorted and deduplicated. */
  writers: string[];
  created: number;
}

export interface MultiLogEntryBody {
  v: 1;
  log: string;
  /** Which writer appended this — equal to `signer`. */
  writer: string;
  /** Per-writer sequence (each writer chains only its own entries). */
  seq: number;
  /** Previous entry id BY THE SAME WRITER, or null for that writer's first. */
  prev: string | null;
  ts: number;
  /** base64url of sealed canonical JSON of the operations. */
  data: string;
}
export type MultiLogEntry = Signed<MultiLogEntryBody>;

export const mlogIdOf = (genesis: MultiLogGenesis): string => cidOf(canonicalBytes(genesis));
export const multiEntryIdOf = (entry: MultiLogEntry): string => cidOf(canonicalBytes(entry));
const aadOf = (logId: string, writer: string, seq: number) => utf8(`pm-mlog:${logId}:${writer}:${seq}`);

export function validateMultiGenesis(g: unknown): asserts g is MultiLogGenesis {
  const x = g as Partial<MultiLogGenesis>;
  if (
    typeof x !== "object" ||
    x === null ||
    x.v !== 1 ||
    x.type !== "pm-mlog" ||
    typeof x.name !== "string" ||
    x.name.length > 200 ||
    !Array.isArray(x.writers) ||
    x.writers.length === 0 ||
    !x.writers.every((w) => isPublicKey(w)) ||
    !Number.isSafeInteger(x.created)
  ) {
    throw new MeshError("bad_genesis");
  }
}

export function createMultiLog(writers: string[], name: string): { genesis: MultiLogGenesis; logId: string; key: Uint8Array } {
  const set = [...new Set(writers)].sort();
  if (set.length === 0 || !set.every((w) => isPublicKey(w))) throw new MeshError("bad_genesis", "writers must be public keys");
  const genesis: MultiLogGenesis = { v: 1, type: "pm-mlog", name, writers: set, created: Date.now() };
  return { genesis, logId: mlogIdOf(genesis), key: randomKey() };
}

/** Checks one entry against the log and this writer's previous entry. Returns an error code, or null when valid. */
export function checkMultiEntry(genesis: MultiLogGenesis, entry: unknown, prev: MultiLogEntry | null): string | null {
  const e = entry as Partial<MultiLogEntry>;
  if (typeof e !== "object" || e === null || e.v !== 1) return "bad_entry";
  if (e.log !== mlogIdOf(genesis)) return "wrong_log";
  if (typeof e.writer !== "string" || !genesis.writers.includes(e.writer)) return "not_writer";
  if (e.signer !== e.writer) return "not_writer";
  if (!verifyObject(e as MultiLogEntry)) return "bad_signature";
  if (prev && prev.writer !== e.writer) return "wrong_writer_chain";
  if (e.seq !== (prev ? prev.seq + 1 : 1)) return "bad_seq";
  if (e.prev !== (prev ? multiEntryIdOf(prev) : null)) return "bad_prev";
  if (typeof e.data !== "string" || !Number.isSafeInteger(e.ts)) return "bad_entry";
  if (e.prev !== null && !isCid(e.prev)) return "bad_prev";
  return null;
}

export function decryptMultiEntry(entry: MultiLogEntry, key: Uint8Array): Op[] {
  return JSON.parse(fromUtf8(open(key, fromB64url(entry.data), aadOf(entry.log, entry.writer, entry.seq)))) as Op[];
}

/** One writer's view: appends to its own chain within a shared multi-writer log. */
export class MultiLogWriter {
  readonly logId: string;
  readonly writer: string;
  private last: MultiLogEntry | null;

  constructor(
    private readonly identity: Identity,
    readonly genesis: MultiLogGenesis,
    private readonly key: Uint8Array,
    last: MultiLogEntry | null = null,
  ) {
    validateMultiGenesis(genesis);
    if (!genesis.writers.includes(identity.publicKey)) throw new MeshError("not_writer", "identity is not an authorized writer");
    this.logId = mlogIdOf(genesis);
    this.writer = identity.publicKey;
    this.last = last;
  }

  get head(): MultiLogEntry | null {
    return this.last;
  }

  append(ops: Op[]): MultiLogEntry {
    for (const op of ops) {
      if (typeof op.t !== "string" || typeof op.k !== "string") throw new MeshError("bad_op", "t and k must be strings");
    }
    const seq = (this.last?.seq ?? 0) + 1;
    const body: MultiLogEntryBody = {
      v: 1,
      log: this.logId,
      writer: this.writer,
      seq,
      prev: this.last ? multiEntryIdOf(this.last) : null,
      ts: Date.now(),
      data: b64url(seal(this.key, canonicalBytes(ops), aadOf(this.logId, this.writer, seq))),
    };
    const entry = signObject(this.identity, body);
    this.last = entry;
    return entry;
  }
}

/** The longest valid prefix of one writer's entries. */
export function validMultiPrefix(genesis: MultiLogGenesis, entries: MultiLogEntry[]): MultiLogEntry[] {
  const out: MultiLogEntry[] = [];
  for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (checkMultiEntry(genesis, e, out[out.length - 1] ?? null)) break;
    out.push(e);
  }
  return out;
}

/** A replica of a multi-writer log: verified entries grouped by writer, no key. Detects per-writer forks. */
export class MultiLogReplica {
  readonly logId: string;
  readonly byWriter = new Map<string, MultiLogEntry[]>();

  constructor(readonly genesis: MultiLogGenesis) {
    validateMultiGenesis(genesis);
    this.logId = mlogIdOf(genesis);
  }

  /** Adds entries in any order. Already-held identical entries are skipped; a conflicting one for a writer+seq is a fork. */
  append(entries: MultiLogEntry[]): number {
    let added = 0;
    for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
      if (!this.genesis.writers.includes(entry.writer) || entry.signer !== entry.writer) {
        throw new MeshError("not_writer", `seq ${entry.seq}`);
      }
      const list = this.byWriter.get(entry.writer) ?? [];
      const held = list[entry.seq - 1];
      if (held) {
        if (multiEntryIdOf(held) !== multiEntryIdOf(entry) && verifyObject(entry)) {
          throw new MeshError("fork", `writer signed two entries for seq ${entry.seq}`);
        }
        continue;
      }
      const err = checkMultiEntry(this.genesis, entry, list[list.length - 1] ?? null);
      if (err) throw new MeshError(err, `seq ${entry.seq}`);
      list.push(entry);
      this.byWriter.set(entry.writer, list);
      added++;
    }
    return added;
  }

  all(): MultiLogEntry[] {
    return [...this.byWriter.values()].flat();
  }

  /** This writer's entries after `seq`. */
  since(writer: string, seq: number): MultiLogEntry[] {
    return (this.byWriter.get(writer) ?? []).slice(Math.max(0, seq));
  }
}

type Stamp = { ts: number; writer: string; seq: number };

/** Deterministic total order over writes: newest `ts` wins, then writer public key, then per-writer seq. */
function later(a: Stamp, b: Stamp): boolean {
  if (a.ts !== b.ts) return a.ts > b.ts;
  if (a.writer !== b.writer) return a.writer > b.writer;
  return a.seq > b.seq;
}

/**
 * Merges a multi-writer log into current state (needs the key). Each writer's chain is validated independently,
 * then every key resolves to its last writer by the deterministic stamp — so all replicas converge regardless of
 * the order they received entries in.
 */
export function materializeMulti(genesis: MultiLogGenesis, entries: MultiLogEntry[], key: Uint8Array): Tables {
  const byWriter = new Map<string, MultiLogEntry[]>();
  for (const e of entries) {
    const list = byWriter.get(e.writer) ?? [];
    list.push(e);
    byWriter.set(e.writer, list);
  }

  const winners = new Map<string, Map<string, { stamp: Stamp; op: Op }>>();
  for (const [writer, list] of byWriter) {
    for (const entry of validMultiPrefix(genesis, list)) {
      const stamp: Stamp = { ts: entry.ts, writer, seq: entry.seq };
      for (const op of decryptMultiEntry(entry, key)) {
        const table = winners.get(op.t) ?? new Map<string, { stamp: Stamp; op: Op }>();
        winners.set(op.t, table);
        const cur = table.get(op.k);
        if (!cur || later(stamp, cur.stamp)) table.set(op.k, { stamp, op });
      }
    }
  }

  const tables: Tables = new Map();
  for (const [name, keys] of winners) {
    const table = new Map<string, unknown>();
    for (const [k, { op }] of keys) if (op.v !== null) table.set(k, op.v);
    tables.set(name, table);
  }
  return tables;
}
