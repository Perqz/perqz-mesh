import {
  b64url,
  canonicalBytes,
  fromB64url,
  fromUtf8,
  type Identity,
  isCid,
  MeshError,
  open,
  seal,
  type Signed,
  signObject,
  utf8,
  verifyObject,
} from "@perqz/mesh-core";
import {
  decryptEntry,
  entryIdOf,
  type LogEntry,
  type LogGenesis,
  logIdOf,
  materialize,
  type Op,
  type Tables,
  validPrefix,
} from "./log.js";

/**
 * A snapshot of a log's materialized state at a point in its chain (borrowed from OrbitDB's snapshots; on the
 * Mesh roadmap). It lets a replica or reader start from the snapshot plus the entries after it, instead of
 * replaying from genesis — the fix for "very long logs replay from the start".
 *
 * Only the writer can make one (it is signed like an entry), the state is sealed with the log key (so replicas
 * still hold ciphertext), and it is anchored to the id of the entry at `seq`, so it cannot be silently
 * attached to a different chain.
 */
export interface LogSnapshotBody {
  v: 1;
  type: "pm-log-snapshot";
  log: string;
  /** State is as of this seq, inclusive. */
  seq: number;
  /** entryId of the entry at `seq` — the anchor that ties the snapshot to the chain. */
  entry: string;
  ts: number;
  /** base64url of sealed canonical JSON of the tables (as a plain object). */
  state: string;
}
export type LogSnapshot = Signed<LogSnapshotBody>;

const snapAad = (logId: string, seq: number) => utf8(`pm-log-snapshot:${logId}:${seq}`);

type TablesObject = Record<string, Record<string, unknown>>;

function tablesToObject(tables: Tables): TablesObject {
  const out: TablesObject = {};
  for (const [t, rows] of tables) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of rows) o[k] = v;
    out[t] = o;
  }
  return out;
}

function objectToTables(obj: TablesObject): Tables {
  const tables: Tables = new Map();
  for (const t of Object.keys(obj)) {
    const rows = new Map<string, unknown>();
    for (const k of Object.keys(obj[t]!)) rows.set(k, obj[t]![k]);
    tables.set(t, rows);
  }
  return tables;
}

/** Builds a signed, sealed snapshot of the state as of the head of `entries` (which must be a valid chain). */
export function createSnapshot(identity: Identity, genesis: LogGenesis, key: Uint8Array, entries: LogEntry[]): LogSnapshot {
  const chain = validPrefix(genesis, entries);
  const last = chain[chain.length - 1];
  if (!last) throw new MeshError("empty_log", "cannot snapshot a log with no entries");
  return snapshotFromState(identity, genesis, key, materialize(genesis, chain, key), last);
}

/**
 * Builds a snapshot from already-materialized state and the entry it reflects — for a writer that keeps state in
 * memory (like {@link MeshDatabase}) and does not want to replay the whole chain just to snapshot it.
 */
export function snapshotFromState(identity: Identity, genesis: LogGenesis, key: Uint8Array, tables: Tables, head: LogEntry): LogSnapshot {
  if (genesis.writer !== identity.publicKey) throw new MeshError("not_writer", "identity is not this log's writer");
  const logId = logIdOf(genesis);
  const body: LogSnapshotBody = {
    v: 1,
    type: "pm-log-snapshot",
    log: logId,
    seq: head.seq,
    entry: entryIdOf(head),
    ts: Date.now(),
    state: b64url(seal(key, canonicalBytes(tablesToObject(tables)), snapAad(logId, head.seq))),
  };
  return signObject(identity, body);
}

/** Checks a snapshot against the log (and, if given, the actual entry at `seq`). Returns an error code or null. */
export function checkSnapshot(genesis: LogGenesis, snapshot: unknown, anchor?: LogEntry | null): string | null {
  const s = snapshot as Partial<LogSnapshot>;
  if (typeof s !== "object" || s === null || s.v !== 1 || s.type !== "pm-log-snapshot") return "bad_snapshot";
  if (s.log !== logIdOf(genesis)) return "wrong_log";
  if (s.signer !== genesis.writer) return "not_writer";
  if (!verifyObject(s as LogSnapshot)) return "bad_signature";
  if (!Number.isSafeInteger(s.seq) || (s.seq ?? 0) < 1) return "bad_snapshot";
  if (typeof s.entry !== "string" || !isCid(s.entry)) return "bad_snapshot";
  if (typeof s.state !== "string" || !Number.isSafeInteger(s.ts)) return "bad_snapshot";
  if (anchor && (anchor.seq !== s.seq || entryIdOf(anchor) !== s.entry)) return "snapshot_mismatch";
  return null;
}

/** Decrypts a snapshot's sealed state into tables (needs the log key). Verify it first with checkSnapshot. */
export function openSnapshot(snapshot: LogSnapshot, key: Uint8Array): Tables {
  const obj = JSON.parse(fromUtf8(open(key, fromB64url(snapshot.state), snapAad(snapshot.log, snapshot.seq)))) as TablesObject;
  return objectToTables(obj);
}

/**
 * Rebuilds current state from a trusted snapshot plus the entries after it, checking the chain continues from
 * the snapshot's anchor. Entries at or before the snapshot's seq are ignored.
 */
export function materializeFrom(genesis: LogGenesis, snapshot: LogSnapshot, key: Uint8Array, laterEntries: LogEntry[]): Tables {
  const err = checkSnapshot(genesis, snapshot);
  if (err) throw new MeshError(err, "snapshot");
  const tables = openSnapshot(snapshot, key);
  const logId = logIdOf(genesis);
  let prevId = snapshot.entry;
  let prevSeq = snapshot.seq;
  for (const entry of [...laterEntries].filter((e) => e.seq > snapshot.seq).sort((a, b) => a.seq - b.seq)) {
    if (entry.log !== logId) throw new MeshError("wrong_log", `seq ${entry.seq}`);
    if (entry.signer !== genesis.writer) throw new MeshError("not_writer", `seq ${entry.seq}`);
    if (!verifyObject(entry)) throw new MeshError("bad_signature", `seq ${entry.seq}`);
    if (entry.seq !== prevSeq + 1) throw new MeshError("bad_seq", `seq ${entry.seq} after ${prevSeq}`);
    if (entry.prev !== prevId) throw new MeshError("bad_prev", `seq ${entry.seq}`);
    for (const op of decryptEntry(entry, key) as Op[]) {
      const table = tables.get(op.t) ?? new Map<string, unknown>();
      if (op.v === null) table.delete(op.k);
      else table.set(op.k, op.v);
      tables.set(op.t, table);
    }
    prevId = entryIdOf(entry);
    prevSeq = entry.seq;
  }
  return tables;
}

/**
 * Splits entries around a trusted snapshot: `drop` can be discarded (compacted away), `keep` must be retained
 * so state can still be rebuilt with {@link materializeFrom}. Dropping entries removes the ability to re-verify
 * the chain from genesis, so compact only against a snapshot you trust (signed by the writer).
 */
export function compact(entries: LogEntry[], snapshot: LogSnapshot): { drop: LogEntry[]; keep: LogEntry[] } {
  const drop: LogEntry[] = [];
  const keep: LogEntry[] = [];
  for (const e of entries) (e.seq <= snapshot.seq ? drop : keep).push(e);
  return { drop, keep };
}
