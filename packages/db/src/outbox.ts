import type { LogEntry } from "./log.js";

/**
 * Offline-first write buffer (borrowed from GunDB's offline-first sync). Log appends are queued here and
 * pushed to replica nodes in order; when the push fails (offline), they stay queued and go out on the next
 * `flush()` — e.g. when connectivity returns or a subscription re-establishes. An optional `store` persists
 * the queue so writes made offline survive a restart.
 *
 * The node's `AppendEntries` is idempotent (an already-held identical entry is skipped), so re-pushing a batch
 * after a partial or uncertain delivery is safe.
 */
export interface OutboxStore {
  load(): LogEntry[] | Promise<LogEntry[]>;
  save(entries: LogEntry[]): void | Promise<void>;
}

export class Outbox {
  private pending: LogEntry[] = [];
  private flushing = false;

  constructor(
    /** Sends a batch of entries to the replicas. Must reject when offline/unreachable so the batch is kept. */
    private readonly push: (entries: LogEntry[]) => Promise<void>,
    private readonly store?: OutboxStore,
    /** Largest batch handed to `push` at once. */
    private readonly batchSize = 100,
  ) {}

  /** Loads any persisted queue. Call once before use when a `store` is given. */
  async init(): Promise<void> {
    if (this.store) this.pending = [...(await this.store.load())];
  }

  get size(): number {
    return this.pending.length;
  }

  pendingEntries(): LogEntry[] {
    return [...this.pending];
  }

  /** Queues an entry (preserving order) and tries to flush. Returns once the attempt settles. */
  async add(entry: LogEntry): Promise<void> {
    this.pending.push(entry);
    await this.persist();
    await this.flush();
  }

  /** Pushes queued entries in order until one batch fails (offline) or the queue drains. */
  async flush(): Promise<{ sent: number; remaining: number }> {
    if (this.flushing) return { sent: 0, remaining: this.pending.length };
    this.flushing = true;
    let sent = 0;
    try {
      while (this.pending.length) {
        const batch = this.pending.slice(0, this.batchSize);
        try {
          await this.push(batch);
        } catch {
          break; // offline or rejected: keep the queue, try again next flush
        }
        this.pending.splice(0, batch.length);
        sent += batch.length;
        await this.persist();
      }
    } finally {
      this.flushing = false;
    }
    return { sent, remaining: this.pending.length };
  }

  private async persist(): Promise<void> {
    if (this.store) await this.store.save(this.pending);
  }
}
