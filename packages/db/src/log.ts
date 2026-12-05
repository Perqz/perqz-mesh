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

/**
 * A database is a change log with ONE writer (the business's operator). Every entry is sealed with a key only
 * the owner and its readers hold, signed by the writer, and chained to the previous entry by hash. Replica nodes
 * can store, check and serve the log, but cannot read it, change it, reorder it or forge entries.
 */
export interface LogGenesis {
  v: 1;
  type: "pm-log";
  name: string;
  /** Public key of the only identity allowed to append. */
  writer: string;
  created: number;
}

export interface LogEntryBody {
  v: 1;
  log: string;
  seq: number;
  prev: string | null;
  ts: number;
  /** base64url of sealed canonical JSON of the operations. */
  data: string;
}
export type LogEntry = Signed<LogEntryBody>;

/** One change: set `k` in table `t` to `v`, or delete it when `v` is null. */
export interface Op {
  t: string;
  k: string;
  v: unknown;
}

export const logIdOf = (genesis: LogGenesis): string => cidOf(canonicalBytes(genesis));
export const entryIdOf = (entry: LogEntry): string => cidOf(canonicalBytes(entry));
const aadOf = (logId: string, seq: number) => utf8(`pm-log:${logId}:${seq}`);

export function validateGenesis(g: unknown): asserts g is LogGenesis {
  const x = g as Partial<LogGenesis>;
  if (
    typeof x !== "object" ||
    x === null ||
    x.v !== 1 ||
    x.type !== "pm-log" ||
    typeof x.name !== "string" ||
    x.name.length > 200 ||
    !isPublicKey(x.writer) ||
    !Number.isSafeInteger(x.created)
  ) {
    throw new MeshError("bad_genesis");
  }
}

export function createLog(writer: Identity, name: string): { genesis: LogGenesis; logId: string; key: Uint8Array } {
  const genesis: LogGenesis = { v: 1, type: "pm-log", name, writer: writer.publicKey, created: Date.now() };
  return { genesis, logId: logIdOf(genesis), key: randomKey() };
}

/** Checks one entry against the log and the entry before it. Returns an error code, or null when valid. */
export function checkEntry(genesis: LogGenesis, entry: unknown, prev: LogEntry | null): string | null {
  const e = entry as Partial<LogEntry>;
  if (typeof e !== "object" || e === null || e.v !== 1) return "bad_entry";
  if (e.log !== logIdOf(genesis)) return "wrong_log";
  if (e.signer !== genesis.writer) return "not_writer";
  if (!verifyObject(e)) return "bad_signature";
  if (e.seq !== (prev ? prev.seq + 1 : 1)) return "bad_seq";
  if (e.prev !== (prev ? entryIdOf(prev) : null)) return "bad_prev";
  if (typeof e.data !== "string" || !Number.isSafeInteger(e.ts)) return "bad_entry";
  if (e.prev !== null && !isCid(e.prev)) return "bad_prev";
  return null;
}

export class LogWriter {
  readonly logId: string;
  private last: LogEntry | null;

  constructor(
    private readonly identity: Identity,
    readonly genesis: LogGenesis,
    private readonly key: Uint8Array,
    last: LogEntry | null = null,
  ) {
    validateGenesis(genesis);
    if (genesis.writer !== identity.publicKey) throw new MeshError("not_writer", "identity is not this log's writer");
    this.logId = logIdOf(genesis);
    this.last = last;
  }

  get head(): LogEntry | null {
    return this.last;
  }

  append(ops: Op[]): LogEntry {
    for (const op of ops) {
      if (typeof op.t !== "string" || typeof op.k !== "string") throw new MeshError("bad_op", "t and k must be strings");
    }
    const seq = (this.last?.seq ?? 0) + 1;
    const body: LogEntryBody = {
      v: 1,
      log: this.logId,
      seq,
      prev: this.last ? entryIdOf(this.last) : null,
      ts: Date.now(),
      data: b64url(seal(this.key, canonicalBytes(ops), aadOf(this.logId, seq))),
    };
    const entry = signObject(this.identity, body);
    this.last = entry;
    return entry;
  }
}

export function decryptEntry(entry: LogEntry, key: Uint8Array): Op[] {
  return JSON.parse(fromUtf8(open(key, fromB64url(entry.data), aadOf(entry.log, entry.seq)))) as Op[];
}

/** What a replica node keeps: verified entries, no key. Detects a writer that signs two different entries for one seq. */
export class LogReplica {
  readonly logId: string;
  readonly entries: LogEntry[] = [];

  constructor(readonly genesis: LogGenesis) {
    validateGenesis(genesis);
    this.logId = logIdOf(genesis);
  }

  get head(): LogEntry | null {
    return this.entries[this.entries.length - 1] ?? null;
  }

  /** Adds entries in order. Already-held identical entries are skipped; a conflicting one is a fork. */
  append(entries: LogEntry[]): number {
    let added = 0;
    for (const entry of entries) {
      const held = this.entries[entry.seq - 1];
      if (held) {
        if (entryIdOf(held) !== entryIdOf(entry) && verifyObject(entry) && entry.signer === this.genesis.writer) {
          throw new MeshError("fork", `writer signed two entries for seq ${entry.seq}`);
        }
        continue;
      }
      const err = checkEntry(this.genesis, entry, this.head);
      if (err) throw new MeshError(err, `seq ${entry.seq}`);
      this.entries.push(entry);
      added++;
    }
    return added;
  }

  since(seq: number): LogEntry[] {
    return this.entries.slice(Math.max(0, seq));
  }
}

export type Tables = Map<string, Map<string, unknown>>;

/** Rebuilds the current state from a log (needs the key). Checks the whole chain on the way. */
export function materialize(genesis: LogGenesis, entries: LogEntry[], key: Uint8Array): Tables {
  const tables: Tables = new Map();
  let prev: LogEntry | null = null;
  for (const entry of entries) {
    const err = checkEntry(genesis, entry, prev);
    if (err) throw new MeshError(err, `seq ${entry.seq}`);
    for (const op of decryptEntry(entry, key)) {
      const table = tables.get(op.t) ?? new Map<string, unknown>();
      if (op.v === null) table.delete(op.k);
      else table.set(op.k, op.v);
      tables.set(op.t, table);
    }
    prev = entry;
  }
  return tables;
}

/** The longest valid prefix of a list of entries. */
export function validPrefix(genesis: LogGenesis, entries: LogEntry[]): LogEntry[] {
  const out: LogEntry[] = [];
  for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (checkEntry(genesis, e, out[out.length - 1] ?? null)) break;
    out.push(e);
  }
  return out;
}

/**
 * Recovery after losing the writer's copy: take what several replicas hold, keep each one's valid prefix, and
 * return the longest. Replicas can withhold the newest entries but cannot forge any, so fetch from several.
 */
export function recover(genesis: LogGenesis, candidates: LogEntry[][]): LogEntry[] {
  const chains = candidates.map((c) => validPrefix(genesis, c));
  let best: LogEntry[] = [];
  for (const chain of chains) if (chain.length > best.length) best = chain;
  for (const chain of chains) {
    const n = Math.min(chain.length, best.length);
    if (n > 0 && entryIdOf(chain[n - 1]!) !== entryIdOf(best[n - 1]!)) {
      throw new MeshError("fork", `replicas disagree at seq ${n}`);
    }
  }
  return best;
}
