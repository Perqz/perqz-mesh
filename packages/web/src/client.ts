import { hex, utf8 } from "./bytes.js";
import { cidOf, type Identity, sha256, signBytes } from "./crypto.js";
import { MeshError } from "./errors.js";
import { type AddedFile, addFile, type AddFileOptions, answerChallenge, type BlockSink, type BlockSource, newNonce, readFile } from "./files.js";
import { type LogEntry, type LogGenesis, logIdOf, recover } from "./log.js";

async function requestMessage(method: string, path: string, ts: string, body: Uint8Array): Promise<Uint8Array> {
  return utf8(`pm-req:1\n${method.toUpperCase()}\n${path}\n${ts}\n${hex(await sha256(body))}`);
}

/** Signed request headers for a write (async; browser build). */
export async function signRequest(identity: Identity, method: string, path: string, body: Uint8Array, now = Date.now()): Promise<Record<string, string>> {
  const ts = String(now);
  return { "x-pm-key": identity.publicKey, "x-pm-ts": ts, "x-pm-sig": await signBytes(identity, await requestMessage(method, path, ts, body)) };
}

export interface ClientOptions {
  peers: string[];
  identity?: Identity;
  /** How many nodes each block is written to. Default 2. */
  replication?: number;
  timeoutMs?: number;
}

export interface NodeInfo {
  nodeId: string;
  publicKey: string;
  version: string;
  capabilities?: Record<string, boolean>;
}

/**
 * A mesh client for the browser (and any `fetch` runtime). Writes each block to several nodes, reads from
 * whichever returns the right bytes. Also a BlockSource/BlockSink, so it plugs straight into addFile/readFile.
 */
export class MeshClient implements BlockSource, BlockSink {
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
      Object.assign(headers, await signRequest(this.opts.identity, method, path, body ?? new Uint8Array(0)));
    }
    if (body) headers["content-type"] = path.startsWith("/v1/blocks") ? "application/octet-stream" : "application/json";
    return fetch(peer + path, { method, headers, body: body as BodyInit | undefined, signal: AbortSignal.timeout(this.timeoutMs) });
  }

  private async json<T>(peer: string, method: string, path: string, value?: unknown, signed = false): Promise<T> {
    const body = value === undefined ? undefined : new TextEncoder().encode(JSON.stringify(value));
    const res = await this.request(peer, method, path, body, signed);
    const out = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
    if (!res.ok) throw new MeshError(out.error ?? `http_${res.status}`, `${peer}: ${out.message ?? res.statusText}`);
    return out;
  }

  info(peer = this.peers[0]!): Promise<NodeInfo> {
    return this.json<NodeInfo>(peer, "GET", "/v1/info");
  }

  async put(data: Uint8Array): Promise<string> {
    const cid = await cidOf(data);
    let stored = 0;
    const errs: string[] = [];
    for (const peer of this.peers) {
      if (stored >= this.replication) break;
      try {
        const res = await this.request(peer, "PUT", `/v1/blocks?cid=${cid}`, data, true);
        if (res.ok) stored++;
        else errs.push(`${peer}: ${res.status}`);
      } catch (e) {
        errs.push(`${peer}: ${(e as Error).message}`);
      }
    }
    if (stored === 0) throw new MeshError("store_failed", errs.join("; "));
    return cid;
  }

  async get(cid: string): Promise<Uint8Array | null> {
    for (const peer of this.peers) {
      try {
        const res = await this.request(peer, "GET", `/v1/blocks/${cid}`);
        if (!res.ok) continue;
        const data = new Uint8Array(await res.arrayBuffer());
        if ((await cidOf(data)) === cid) return data;
      } catch {
        // try the next node
      }
    }
    return null;
  }

  async challenge(peer: string, cid: string, nonce = newNonce()): Promise<{ nonce: string; answer: string }> {
    const { answer } = await this.json<{ answer: string }>(peer, "POST", "/v1/challenge", { cid, nonce });
    return { nonce, answer };
  }

  /** Writes a file (sealed when a key is given) across the mesh and returns its root ID. */
  addFile(data: Uint8Array, opts?: AddFileOptions): Promise<AddedFile> {
    return addFile(this, data, opts);
  }
  readFile(root: string, opts?: { key?: Uint8Array }): Promise<Uint8Array> {
    return readFile(this, root, opts);
  }

  async runJob(peer: string, spec: unknown): Promise<unknown> {
    const { result } = await this.json<{ result: unknown }>(peer, "POST", "/v1/jobs", { spec }, true);
    return result;
  }

  async registerLog(genesis: LogGenesis): Promise<number> {
    let ok = 0;
    for (const peer of this.peers) {
      try {
        await this.json(peer, "POST", "/v1/logs", { genesis }, true);
        ok++;
      } catch {
        // node refused or down
      }
    }
    if (ok === 0) throw new MeshError("store_failed", "no node accepted the log");
    return ok;
  }

  async pushEntries(logId: string, entries: LogEntry[]): Promise<number> {
    let n = 0;
    for (const peer of this.peers) {
      try {
        await this.json(peer, "POST", `/v1/logs/${logId}/entries`, { entries });
        n++;
      } catch {
        // node lacks the log or is down
      }
    }
    return n;
  }

  /** Reads a log back from every node that has it and returns the recovered (longest valid) chain. */
  async fetchLog(genesis: LogGenesis): Promise<LogEntry[]> {
    const id = await logIdOf(genesis);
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
        // skip this node
      }
    }
    return recover(genesis, copies);
  }

  async answerFor(block: Uint8Array, nonce: string): Promise<string> {
    return answerChallenge(block, nonce);
  }
}
