import { type Identity, isCid } from "@perqz/mesh-core";
import type { LogEntry, LogGenesis } from "@perqz/mesh-db";
import { MeshClient } from "./client.js";

/** What the replicator needs from a node: its blocks, its logs, and who to talk to. */
export interface ReplicationTarget {
  readonly nodeId: string;
  readonly identity: Identity;
  peerList(): string[];
  blocks: { list(): Promise<string[]>; get(cid: string): Promise<Uint8Array | null> };
  logs: { list(): Promise<string[]>; get(id: string): Promise<{ genesis: LogGenesis; entries: LogEntry[] } | null> };
}

export interface ReplicatorOptions {
  /** How many nodes should hold each block/log (this node counts as one). Default 3. */
  factor?: number;
  /** Milliseconds between sweeps. Default 60s. */
  intervalMs?: number;
  /** Blocks processed per sweep (keeps each sweep bounded). Default 200. */
  batch?: number;
}

/**
 * Keeps the data this node holds replicated across the mesh, and heals under-replication when a node drops out.
 *
 * To bound work, a node only drives replication for the blocks it is *primary* for: the holder whose nodeId is
 * closest (XOR on the id bytes) to the block id. Every block has exactly one primary among the nodes that hold
 * it, so each block is driven by one node, yet if that node dies another holder becomes primary and takes over.
 * Logs are pushed to `factor` nodes (register + new entries); the writer's own recovery (`recover`) still works.
 */
export class Replicator {
  private timer: ReturnType<typeof setInterval> | null = null;
  private cursor = 0;
  private readonly factor: number;
  private readonly intervalMs: number;
  private readonly batch: number;
  private idCache = new Map<string, string>(); // peer url -> nodeId

  constructor(
    private readonly node: ReplicationTarget,
    opts: ReplicatorOptions = {},
  ) {
    this.factor = opts.factor ?? 3;
    this.intervalMs = opts.intervalMs ?? 60_000;
    this.batch = opts.batch ?? 200;
  }

  private async peerIds(peers: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    await Promise.all(
      peers.map(async (p) => {
        const cached = this.idCache.get(p);
        if (cached) return void out.set(p, cached);
        try {
          const info = await new MeshClient({ peers: [p] }).info(p);
          if (info.nodeId) {
            this.idCache.set(p, info.nodeId);
            out.set(p, info.nodeId);
          }
        } catch {
          /* unreachable this round */
        }
      }),
    );
    return out;
  }

  /** True when this node's id is the closest (to `key`) among itself and the given holder ids. */
  private isPrimary(key: string, holderIds: string[]): boolean {
    let best = this.node.nodeId;
    for (const id of holderIds) if (closer(key, id, best)) best = id;
    return best === this.node.nodeId;
  }

  private async peersHolding(cid: string, peers: string[]): Promise<string[]> {
    const held: string[] = [];
    const client = new MeshClient({ peers });
    await Promise.all(peers.map(async (p) => void ((await client.hasBlock(p, cid)) && held.push(p))));
    return held;
  }

  /** Ensure a single block is held by at least `factor` nodes (this node included). Returns copies pushed. */
  async replicateBlock(cid: string): Promise<number> {
    const peers = this.node.peerList();
    if (!peers.length) return 0;
    const holders = await this.peersHolding(cid, peers);
    const have = holders.length + 1; // + self
    if (have >= this.factor) return 0;
    const data = await this.node.blocks.get(cid);
    if (!data) return 0;
    const holderSet = new Set(holders);
    const candidates = peers.filter((p) => !holderSet.has(p));
    let pushed = 0;
    const client = new MeshClient({ peers: candidates, identity: this.node.identity, replication: this.factor - have });
    for (const peer of candidates) {
      if (have + pushed >= this.factor) break;
      try {
        const res = await client.putBlockTo(peer, data);
        if (res) pushed++;
      } catch {
        /* peer refused (not a publisher there) or is down */
      }
    }
    return pushed;
  }

  /** Push a log's genesis and entries to `factor` peers. */
  async replicateLog(id: string): Promise<number> {
    const local = await this.node.logs.get(id);
    if (!local) return 0;
    const peers = this.node.peerList();
    let copies = 0;
    await Promise.all(
      peers.map(async (peer) => {
        try {
          const client = new MeshClient({ peers: [peer], identity: this.node.identity });
          await client.registerLog(local.genesis).catch(() => undefined);
          if (local.entries.length) await client.pushEntries(id, local.entries);
          copies++;
        } catch {
          /* skip */
        }
      }),
    );
    return copies;
  }

  /** One sweep: a bounded batch of blocks this node is primary for, plus every local log. */
  async sweep(): Promise<{ checked: number; pushed: number; logs: number }> {
    const peers = this.node.peerList();
    const ids = await this.peerIds(peers);
    const reachable = [...ids.keys()];
    const all = await this.node.blocks.list();
    const slice = all.slice(this.cursor, this.cursor + this.batch);
    this.cursor = this.cursor + this.batch >= all.length ? 0 : this.cursor + this.batch;
    let checked = 0;
    let pushed = 0;
    for (const cid of slice) {
      if (!isCid(cid)) continue;
      // only the primary holder drives replication for a block
      const holders = await this.peersHolding(cid, reachable);
      const holderIds = holders.map((p) => ids.get(p)).filter((x): x is string => !!x);
      if (!this.isPrimary(cid, holderIds)) continue;
      checked++;
      if (holders.length + 1 < this.factor) pushed += await this.replicateBlock(cid);
    }
    let logs = 0;
    for (const id of await this.node.logs.list()) logs += (await this.replicateLog(id)) > 0 ? 1 : 0;
    return { checked, pushed, logs };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), this.intervalMs);
    if (typeof this.timer === "object" && "unref" in this.timer) this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** XOR-distance comparison on two node/content ids: is `a` closer to `key` than `b`? Compares id strings byte-wise. */
function closer(key: string, a: string, b: string): boolean {
  const k = bytesOf(key);
  const ab = bytesOf(a);
  const bb = bytesOf(b);
  const n = Math.max(k.length, ab.length, bb.length);
  for (let i = 0; i < n; i++) {
    const da = (k[i] ?? 0) ^ (ab[i] ?? 0);
    const db = (k[i] ?? 0) ^ (bb[i] ?? 0);
    if (da !== db) return da < db;
  }
  return false;
}

const bytesOf = (s: string): number[] => {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff);
  return out;
};

