import { b64url, canonicalBytes, fromB64url, fromUtf8, utf8 } from "./bytes.js";
import { cidOf, type Identity, isCid, isPublicKey, open, randomKey, seal, type Signed, signObject, verifyObject } from "./crypto.js";
import { MeshError } from "./errors.js";

/** A single-writer, sealed, signed, hash-chained change log (async, browser build). Mirrors @perqz/mesh-db. */
export interface LogGenesis {
  v: 1;
  type: "pm-log";
  name: string;
  writer: string;
  created: number;
}
export interface LogEntryBody {
  v: 1;
  log: string;
  seq: number;
  prev: string | null;
  ts: number;
  data: string;
}
export type LogEntry = Signed<LogEntryBody>;
export interface Op {
  t: string;
  k: string;
  v: unknown;
}

export const logIdOf = (g: LogGenesis): Promise<string> => cidOf(canonicalBytes(g));
export const entryIdOf = (e: LogEntry): Promise<string> => cidOf(canonicalBytes(e));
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

export function createLog(writer: Identity, name: string): { genesis: LogGenesis; key: Uint8Array } {
  return { genesis: { v: 1, type: "pm-log", name, writer: writer.publicKey, created: Date.now() }, key: randomKey() };
}

/** null when valid; else an error code. Async because it verifies a signature. */
export async function checkEntry(genesis: LogGenesis, entry: unknown, prev: LogEntry | null): Promise<string | null> {
  const e = entry as Partial<LogEntry>;
  if (typeof e !== "object" || e === null || e.v !== 1) return "bad_entry";
  if (e.log !== (await logIdOf(genesis))) return "wrong_log";
  if (e.signer !== genesis.writer) return "not_writer";
  if (!(await verifyObject(e))) return "bad_signature";
  if (e.seq !== (prev ? prev.seq + 1 : 1)) return "bad_seq";
  if (e.prev !== (prev ? await entryIdOf(prev) : null)) return "bad_prev";
  if (typeof e.data !== "string" || !Number.isSafeInteger(e.ts)) return "bad_entry";
  if (e.prev !== null && !isCid(e.prev)) return "bad_prev";
  return null;
}

export class LogWriter {
  private last: LogEntry | null;
  private logId: string | null = null;

  constructor(
    private readonly identity: Identity,
    readonly genesis: LogGenesis,
    private readonly key: Uint8Array,
    last: LogEntry | null = null,
  ) {
    validateGenesis(genesis);
    if (genesis.writer !== identity.publicKey) throw new MeshError("not_writer", "identity is not this log's writer");
    this.last = last;
  }

  get head(): LogEntry | null {
    return this.last;
  }

  async append(ops: Op[]): Promise<LogEntry> {
    for (const op of ops) if (typeof op.t !== "string" || typeof op.k !== "string") throw new MeshError("bad_op", "t and k must be strings");
    this.logId ??= await logIdOf(this.genesis);
    const seq = (this.last?.seq ?? 0) + 1;
    const body: LogEntryBody = {
      v: 1,
      log: this.logId,
      seq,
      prev: this.last ? await entryIdOf(this.last) : null,
      ts: Date.now(),
      data: b64url(await seal(this.key, canonicalBytes(ops), aadOf(this.logId, seq))),
    };
    const entry = await signObject(this.identity, body);
    this.last = entry;
    return entry;
  }
}

export async function decryptEntry(entry: LogEntry, key: Uint8Array): Promise<Op[]> {
  return JSON.parse(fromUtf8(await open(key, fromB64url(entry.data), aadOf(entry.log, entry.seq)))) as Op[];
}

export type Tables = Map<string, Map<string, unknown>>;

export async function materialize(genesis: LogGenesis, entries: LogEntry[], key: Uint8Array): Promise<Tables> {
  const tables: Tables = new Map();
  let prev: LogEntry | null = null;
  for (const entry of entries) {
    const err = await checkEntry(genesis, entry, prev);
    if (err) throw new MeshError(err, `seq ${entry.seq}`);
    for (const op of await decryptEntry(entry, key)) {
      const table = tables.get(op.t) ?? new Map<string, unknown>();
      if (op.v === null) table.delete(op.k);
      else table.set(op.k, op.v);
      tables.set(op.t, table);
    }
    prev = entry;
  }
  return tables;
}

export async function validPrefix(genesis: LogGenesis, entries: LogEntry[]): Promise<LogEntry[]> {
  const out: LogEntry[] = [];
  for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (await checkEntry(genesis, e, out[out.length - 1] ?? null)) break;
    out.push(e);
  }
  return out;
}

export async function recover(genesis: LogGenesis, candidates: LogEntry[][]): Promise<LogEntry[]> {
  const chains: LogEntry[][] = [];
  for (const c of candidates) chains.push(await validPrefix(genesis, c));
  let best: LogEntry[] = [];
  for (const chain of chains) if (chain.length > best.length) best = chain;
  for (const chain of chains) {
    const n = Math.min(chain.length, best.length);
    if (n > 0 && (await entryIdOf(chain[n - 1]!)) !== (await entryIdOf(best[n - 1]!))) throw new MeshError("fork", `replicas disagree at seq ${n}`);
  }
  return best;
}

/** Turn tables into a plain object (sorted) for display or comparison. */
export function tablesToObject(tables: Tables): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [t, rows] of [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    out[t] = {};
    for (const [k, v] of [...rows].sort((a, b) => (a[0] < b[0] ? -1 : 1))) out[t]![k] = v;
  }
  return out;
}
