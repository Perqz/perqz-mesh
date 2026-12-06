import { MeshClient } from "./client.js";

/** Where known peers live. A node passes its own peer set so membership has one source of truth. */
export interface PeerStore {
  list(): string[];
  add(url: string): boolean;
  remove(url: string): void;
}

/**
 * Gossip membership: nodes learn each other over the existing HTTP API, with no central registry.
 * Each round a node announces itself to every peer it knows (`POST /v1/peers`) and pulls their peer lists
 * (`GET /v1/peers`), so the overlay becomes fully connected while the graph is connected. Peers that fail
 * several rounds in a row are dropped. Deliberately simple (not a routed DHT), which is enough for a small
 * to medium mesh and leaves room for a DHT later behind the same peer set.
 */
export interface MembershipOptions {
  selfUrl: string;
  store: PeerStore;
  intervalMs?: number;
  /** Drop a peer after this many consecutive failed rounds. Default 5 (0 = never drop). */
  dropAfter?: number;
}

export class Membership {
  private misses = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly selfUrl: string;
  private readonly store: PeerStore;
  private readonly intervalMs: number;
  private readonly dropAfter: number;

  constructor(opts: MembershipOptions) {
    this.selfUrl = norm(opts.selfUrl);
    this.store = opts.store;
    this.intervalMs = opts.intervalMs ?? 30_000;
    this.dropAfter = opts.dropAfter ?? 5;
  }

  /** One gossip round: announce self to each peer, pull their peers, drop the persistently dead. */
  async round(): Promise<void> {
    const targets = this.store.list();
    await Promise.all(
      targets.map(async (peer) => {
        try {
          await announce(peer, this.selfUrl).catch(() => undefined);
          const client = new MeshClient({ peers: [peer] });
          await client.info(peer); // reachability (throws when down)
          for (const p of await client.discover()) if (norm(p) !== this.selfUrl) this.store.add(p);
          this.misses.delete(peer);
        } catch {
          const n = (this.misses.get(peer) ?? 0) + 1;
          this.misses.set(peer, n);
          if (this.dropAfter > 0 && n >= this.dropAfter) {
            this.store.remove(peer);
            this.misses.delete(peer);
          }
        }
      }),
    );
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.round().catch(() => undefined), this.intervalMs);
    if (typeof this.timer === "object" && "unref" in this.timer) this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

const norm = (u: string) => u.replace(/\/+$/, "");

/** Tell a peer that `selfUrl` is a node, so discovery is mutual. No-op against nodes that do not accept it. */
export async function announce(peer: string, selfUrl: string): Promise<void> {
  const res = await fetch(norm(peer) + "/v1/peers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: selfUrl }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok && res.status !== 404) throw new Error(`announce ${res.status}`);
}
