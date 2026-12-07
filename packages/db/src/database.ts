import type { Identity } from "@perqz/mesh-core";
import { decryptEntry, type LogEntry, type LogGenesis, LogWriter, type Op, type Tables } from "./log.js";
import { type LogSnapshot, snapshotFromState } from "./snapshot.js";

/**
 * A small key-value database on top of a log. The writer keeps state in memory and hands every new entry to
 * `onEntry` (for example, to push it to replica nodes).
 */
export class MeshDatabase {
  private readonly writer: LogWriter;
  private readonly tables: Tables = new Map();
  private readonly identity: Identity;
  private readonly genesis: LogGenesis;
  private readonly key: Uint8Array;

  constructor(opts: {
    identity: Identity;
    genesis: LogGenesis;
    key: Uint8Array;
    /** Existing entries, already verified, to resume from. */
    entries?: LogEntry[];
    onEntry?: (entry: LogEntry) => void | Promise<void>;
  }) {
    const entries = opts.entries ?? [];
    this.writer = new LogWriter(opts.identity, opts.genesis, opts.key, entries[entries.length - 1] ?? null);
    for (const e of entries) this.apply(decryptEntry(e, opts.key));
    this.identity = opts.identity;
    this.genesis = opts.genesis;
    this.key = opts.key;
    this.onEntry = opts.onEntry;
  }

  private onEntry?: (entry: LogEntry) => void | Promise<void>;

  get logId() {
    return this.writer.logId;
  }

  private apply(ops: Op[]) {
    for (const op of ops) {
      const t = this.tables.get(op.t) ?? new Map<string, unknown>();
      if (op.v === null) t.delete(op.k);
      else t.set(op.k, structuredClone(op.v));
      this.tables.set(op.t, t);
    }
  }

  /** Applies several changes as one log entry. */
  async batch(ops: Op[]): Promise<LogEntry> {
    const entry = this.writer.append(ops);
    this.apply(ops);
    await this.onEntry?.(entry);
    return entry;
  }

  put(table: string, key: string, value: unknown) {
    return this.batch([{ t: table, k: key, v: value === undefined ? null : value }]);
  }

  delete(table: string, key: string) {
    return this.batch([{ t: table, k: key, v: null }]);
  }

  get<T = unknown>(table: string, key: string): T | undefined {
    const v = this.tables.get(table)?.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }

  list<T = unknown>(table: string): Array<[string, T]> {
    return [...(this.tables.get(table) ?? new Map()).entries()].map(([k, v]) => [k, structuredClone(v) as T]);
  }

  /**
   * A signed, sealed snapshot of the current state. A replica can rebuild from this plus the entries after it,
   * instead of replaying the whole log from genesis. Throws if the log is still empty.
   */
  snapshot(): LogSnapshot {
    const head = this.writer.head;
    if (!head) throw new Error("cannot snapshot a log with no entries");
    return snapshotFromState(this.identity, this.genesis, this.key, this.tables, head);
  }
}
