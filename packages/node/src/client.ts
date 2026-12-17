import { cidOf, type Identity, MeshError } from "@perqz/mesh-core";
import {
  addFile,
  type AddFileOptions,
  type BlockSink,
  type BlockSource,
  checkAnswer,
  type PreparedChallenge,
  readFile,
} from "@perqz/mesh-storage";
import { agree, jobIdOf, type JobResult, type JobSpec } from "@perqz/mesh-compute";
import {
  type AccelJobResult,
  type AccelJobSpec,
  type AcceleratorRequirement,
  accelJobIdOf,
  agreeAccel,
  matchNodeAccelerators,
  type SignedAcceleratorCapability,
  verifyAcceleratorCapability,
} from "@perqz/mesh-accelerate";
import { type LogEntry, type LogGenesis, logIdOf, recover } from "@perqz/mesh-db";
import { signRequest } from "./auth.js";

export interface ClientOptions {
  /** Node base URLs, e.g. http://127.0.0.1:4737 */
  peers: string[];
  /** Needed for writes (blocks, logs, jobs). */
  identity?: Identity;
  /** How many nodes each block is written to. Default 2. */
  replication?: number;
  timeoutMs?: number;
}

/** Talks to many nodes: writes each block to several, reads from whichever answers with the right bytes. */
export class MeshClient {
  peers: string[];
  readonly replication: number;
  private readonly timeoutMs: number;

  constructor(private readonly opts: ClientOptions) {
    this.peers = [...new Set(opts.peers.map((p) => p.replace(/\/+$/, "")))];
    this.replication = opts.replication ?? 2;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  private async request(peer: string, method: string, path: string, body?: Uint8Array, signed = false): Promise<Response> {
    const headers: Record<string, string> = {};
    if (signed) {
      if (!this.opts.identity) throw new MeshError("identity_required", "writes need an identity");
      Object.assign(headers, signRequest(this.opts.identity, method, path, body ?? new Uint8Array(0)));
    }
    if (body) headers["content-type"] = path.startsWith("/v1/blocks") ? "application/octet-stream" : "application/json";
    return fetch(peer + path, { method, headers, body, signal: AbortSignal.timeout(this.timeoutMs) });
  }

  private async json<T>(peer: string, method: string, path: string, value?: unknown, signed = false): Promise<T> {
    const body = value === undefined ? undefined : new TextEncoder().encode(JSON.stringify(value));
    const res = await this.request(peer, method, path, body, signed);
    const out = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
    if (!res.ok) throw new MeshError(out.error ?? `http_${res.status}`, `${peer}: ${out.message ?? res.statusText}`);
    return out;
  }

  info(peer: string) {
    return this.json<{
      nodeId: string;
      publicKey: string;
      version: string;
      capabilities: Record<string, boolean>;
      accelerators?: SignedAcceleratorCapability[];
      accelBusy?: boolean;
      activeAccelJobs?: number;
    }>(peer, "GET", "/v1/info");
  }

  /** Learns more nodes from the known ones' peer lists. */
  async discover(): Promise<string[]> {
    for (const peer of [...this.peers]) {
      try {
        const { peers } = await this.json<{ peers: string[] }>(peer, "GET", "/v1/peers");
        for (const p of peers) if (!this.peers.includes(p)) this.peers.push(p);
      } catch {
        /* unreachable peer */
      }
    }
    return this.peers;
  }

  async putBlock(data: Uint8Array): Promise<{ cid: string; stored: string[] }> {
    const cid = cidOf(data);
    const stored: string[] = [];
    const errors: string[] = [];
    for (const peer of this.peers) {
      if (stored.length >= this.replication) break;
      try {
        const res = await this.request(peer, "PUT", `/v1/blocks?cid=${cid}`, data, true);
        if (res.ok) stored.push(peer);
        else errors.push(`${peer}: ${res.status}`);
      } catch (e) {
        errors.push(`${peer}: ${(e as Error).message}`);
      }
    }
    if (!stored.length) throw new MeshError("store_failed", errors.join("; ") || "no peers");
    return { cid, stored };
  }

  async getBlock(cid: string): Promise<Uint8Array | null> {
    for (const peer of this.peers) {
      try {
        const res = await this.request(peer, "GET", `/v1/blocks/${cid}`);
        if (!res.ok) continue;
        const data = new Uint8Array(await res.arrayBuffer());
        if (cidOf(data) === cid) return data; // a node that serves wrong bytes is simply skipped
      } catch {
        /* try the next node */
      }
    }
    return null;
  }

  /** Cheap presence check (HEAD): does this one peer hold the block? For a proof it still holds the bytes, use checkStorage. */
  async hasBlock(peer: string, cid: string): Promise<boolean> {
    try {
      const res = await this.request(peer, "HEAD", `/v1/blocks/${cid}`);
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Store a block on one specific peer (used by the replicator). Returns true on success. */
  async putBlockTo(peer: string, data: Uint8Array): Promise<boolean> {
    const res = await this.request(peer, "PUT", `/v1/blocks?cid=${cidOf(data)}`, data, true);
    return res.ok;
  }

  asSource(): BlockSource {
    return { get: (cid) => this.getBlock(cid) };
  }
  asSink(): BlockSink {
    return { put: async (data) => (await this.putBlock(data)).cid };
  }

  addFile(data: Uint8Array, opts?: AddFileOptions) {
    return addFile(this.asSink(), data, opts);
  }
  readFile(root: string, opts?: { key?: Uint8Array }) {
    return readFile(this.asSource(), root, opts);
  }

  /** Asks one node to prove it still holds a block, using a challenge prepared earlier. */
  async checkStorage(peer: string, challenge: PreparedChallenge): Promise<boolean> {
    try {
      const { answer } = await this.json<{ answer: string }>(peer, "POST", "/v1/challenge", {
        cid: challenge.cid,
        nonce: challenge.nonce,
      });
      return checkAnswer(challenge.expected, answer);
    } catch {
      return false;
    }
  }

  /**
   * Runs a job on `nodes` compute nodes and accepts the output only when `quorum` of them signed the same one.
   * The module and input must already be stored on the mesh.
   */
  async runJob(
    spec: JobSpec,
    opts: { nodes?: number; quorum?: number; trusted?: ReadonlySet<string> } = {},
  ): Promise<{ output: string; signers: string[]; results: JobResult[] }> {
    const nodes = opts.nodes ?? 3;
    const quorum = opts.quorum ?? Math.floor(nodes / 2) + 1;
    const targets: string[] = [];
    for (const peer of this.peers) {
      if (targets.length >= nodes) break;
      try {
        if ((await this.info(peer)).capabilities.compute) targets.push(peer);
      } catch {
        /* skip */
      }
    }
    if (targets.length < quorum) throw new MeshError("not_enough_nodes", `${targets.length} compute nodes, quorum ${quorum}`);
    const settled = await Promise.allSettled(
      targets.map((p) => this.json<{ result: JobResult }>(p, "POST", "/v1/jobs", { spec }, true)),
    );
    const results = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value.result] : []));
    const agreed = agree(results, jobIdOf(spec), quorum, opts.trusted);
    if (!agreed) {
      const reasons = settled.flatMap((s) => (s.status === "rejected" ? [String((s.reason as Error).message)] : []));
      throw new MeshError("no_quorum", reasons.join("; ") || "nodes disagreed");
    }
    return { ...agreed, results };
  }

  /** Finds peers offering at least one valid, signed accelerator matching `requirement`. */
  async findAccelerators(
    requirement: AcceleratorRequirement,
    opts: { skipBusy?: boolean } = {},
  ): Promise<{ peer: string; nodeId: string; publicKey: string; accelerators: SignedAcceleratorCapability[] }[]> {
    const matches: { peer: string; nodeId: string; publicKey: string; accelerators: SignedAcceleratorCapability[] }[] = [];
    for (const peer of this.peers) {
      try {
        const info = await this.info(peer);
        if (opts.skipBusy && info.accelBusy) continue;
        const valid = (info.accelerators ?? []).filter(
          (cap) => verifyAcceleratorCapability(cap) && cap.signer === info.publicKey,
        );
        const matched = matchNodeAccelerators(valid, requirement);
        if (matched.length) {
          matches.push({ peer, nodeId: info.nodeId, publicKey: info.publicKey, accelerators: matched });
        }
      } catch {
        /* unreachable peer */
      }
    }
    return matches;
  }

  /**
   * Runs an accelerated job (`pm-accel-1`) on `nodes` matching peers and accepts the output when `quorum` agree.
   */
  async runAccelJob(
    spec: AccelJobSpec,
    opts: { nodes?: number; quorum?: number; trusted?: ReadonlySet<string> } = {},
  ): Promise<{ output: string; signers: string[]; results: AccelJobResult[] }> {
    const nodes = opts.nodes ?? 1;
    const quorum = opts.quorum ?? 1;
    const matchedPeers = await this.findAccelerators(spec.accelerator);
    const targets = matchedPeers.slice(0, nodes).map((m) => m.peer);
    if (targets.length < quorum) {
      throw new MeshError("not_enough_nodes", `${targets.length} matching accelerator nodes, quorum ${quorum}`);
    }
    const settled = await Promise.allSettled(
      targets.map((p) => this.json<{ result: AccelJobResult }>(p, "POST", "/v1/jobs", { spec }, true)),
    );
    const results = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value.result] : []));
    const agreed = agreeAccel(results, accelJobIdOf(spec), quorum, opts.trusted);
    if (!agreed) {
      const reasons = settled.flatMap((s) => (s.status === "rejected" ? [String((s.reason as Error).message)] : []));
      throw new MeshError("no_quorum", reasons.join("; ") || "nodes disagreed");
    }
    return { ...agreed, results };
  }

  /** Registers a log on every reachable node. */
  async registerLog(genesis: LogGenesis): Promise<string[]> {
    const ok: string[] = [];
    for (const peer of this.peers) {
      try {
        await this.json(peer, "POST", "/v1/logs", { genesis }, true);
        ok.push(peer);
      } catch {
        /* skip */
      }
    }
    if (!ok.length) throw new MeshError("store_failed", "no node accepted the log");
    return ok;
  }

  /** Sends entries to every node holding the log. Returns how many nodes now hold them. */
  async pushEntries(logId: string, entries: LogEntry[]): Promise<number> {
    let n = 0;
    for (const peer of this.peers) {
      try {
        await this.json(peer, "POST", `/v1/logs/${logId}/entries`, { entries });
        n++;
      } catch {
        /* node lacks the log or is down */
      }
    }
    return n;
  }

  /** Fetches a log from every node and returns the longest valid copy (see `recover`). */
  async fetchLog(genesis: LogGenesis): Promise<LogEntry[]> {
    const id = logIdOf(genesis);
    const copies: LogEntry[][] = [];
    for (const peer of this.peers) {
      try {
        const all: LogEntry[] = [];
        for (;;) {
          const { entries } = await this.json<{ entries: LogEntry[] }>(peer, "GET", `/v1/logs/${id}/entries?since=${all.length}`);
          all.push(...entries);
          if (entries.length < 1000) break;
        }
        copies.push(all);
      } catch {
        /* skip */
      }
    }
    return recover(genesis, copies);
  }
}
