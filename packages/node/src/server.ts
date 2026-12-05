import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type Identity, isCid, MeshError, MESH_PROTOCOL_VERSION, nodeIdOf, utf8 } from "@perqz/mesh-core";
import { FsBlockStore, MAX_BLOCK_SIZE, respondToChallenge } from "@perqz/mesh-storage";
import { executeJob, type JobLimits, validateSpec } from "@perqz/mesh-compute";
import type { LogEntry } from "@perqz/mesh-db";
import { verifyRequest } from "./auth.js";
import { FsLogStore } from "./logstore.js";
import { MeshClient } from "./client.js";

export const VERSION = "0.1.0";

export interface NodeOptions {
  dataDir: string;
  identity: Identity;
  port?: number;
  host?: string;
  /**
   * Public keys allowed to store blocks, register logs and run jobs here. "any" opens the node to everyone;
   * only do that on a private network. Default: nobody but the node itself.
   */
  publishers?: string[] | "any";
  /** Run compute jobs. Default false. */
  compute?: boolean;
  maxJobLimits?: Partial<JobLimits>;
  /** Stop accepting new blocks above this many bytes. */
  maxStorageBytes?: number;
  /** Other nodes, shared through /v1/peers and used to fetch job inputs this node lacks. */
  peers?: string[];
  /** Address other nodes should use to reach this one. */
  publicUrl?: string;
}

const MAX_JSON = 4 * 1024 * 1024;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export class MeshNode {
  readonly blocks: FsBlockStore;
  readonly logs: FsLogStore;
  readonly nodeId: string;
  private server: Server | null = null;
  private peers: Set<string>;
  private storedBytes: number | null = null;
  url = "";

  constructor(readonly opts: NodeOptions) {
    this.blocks = new FsBlockStore(join(opts.dataDir, "blocks"));
    this.logs = new FsLogStore(join(opts.dataDir, "logs"));
    this.nodeId = nodeIdOf(opts.identity.publicKey);
    this.peers = new Set(opts.peers ?? []);
  }

  async start(): Promise<string> {
    this.storedBytes = await this.blocks.size();
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e) => this.fail(res, e));
    });
    await new Promise<void>((resolve) => this.server!.listen(this.opts.port ?? 0, this.opts.host ?? "127.0.0.1", resolve));
    const addr = this.server.address() as AddressInfo;
    const host = addr.family === "IPv6" ? `[${addr.address}]` : addr.address;
    this.url = this.opts.publicUrl ?? `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${addr.port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  addPeer(url: string) {
    if (url !== this.url) this.peers.add(url.replace(/\/+$/, ""));
  }

  private allowed(key: string | null): boolean {
    if (!key) return false;
    const p = this.opts.publishers;
    if (p === "any") return true;
    return key === this.opts.identity.publicKey || (p ?? []).includes(key);
  }

  private requirePublisher(req: IncomingMessage, path: string, body: Uint8Array): string {
    const key = verifyRequest(req.headers, req.method ?? "GET", path, body);
    if (!key) throw new HttpError(401, "unauthorized", "missing or invalid request signature");
    if (!this.allowed(key)) throw new HttpError(403, "forbidden", "this key may not publish to this node");
    return key;
  }

  private async body(req: IncomingMessage, limit: number): Promise<Uint8Array> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) throw new HttpError(413, "too_large");
      parts.push(chunk as Buffer);
    }
    return new Uint8Array(Buffer.concat(parts));
  }

  private json(res: ServerResponse, status: number, value: unknown) {
    const b = utf8(JSON.stringify(value));
    res.writeHead(status, { "content-type": "application/json", "content-length": b.length });
    res.end(b);
  }

  private fail(res: ServerResponse, e: unknown) {
    if (res.headersSent) return void res.destroy();
    if (e instanceof HttpError) return this.json(res, e.status, { error: e.code, message: e.message });
    if (e instanceof MeshError) return this.json(res, 400, { error: e.code, message: e.message });
    this.json(res, 500, { error: "internal" });
  }

  private parse(body: Uint8Array): Record<string, unknown> {
    try {
      const v = JSON.parse(Buffer.from(body).toString("utf8"));
      if (typeof v !== "object" || v === null) throw new Error();
      return v;
    } catch {
      throw new HttpError(400, "bad_json");
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://node");
    const path = url.pathname + url.search;
    const method = req.method ?? "GET";
    const seg = url.pathname.split("/").filter(Boolean);
    if (seg[0] !== "v1") throw new HttpError(404, "not_found");

    // GET /v1/info
    if (method === "GET" && seg[1] === "info" && seg.length === 2) {
      return this.json(res, 200, {
        protocol: MESH_PROTOCOL_VERSION,
        version: VERSION,
        nodeId: this.nodeId,
        publicKey: this.opts.identity.publicKey,
        capabilities: { storage: true, logs: true, compute: !!this.opts.compute },
        open: this.opts.publishers === "any",
      });
    }
    // GET /v1/peers
    if (method === "GET" && seg[1] === "peers" && seg.length === 2) {
      return this.json(res, 200, { peers: [...this.peers] });
    }

    if (seg[1] === "blocks") {
      const cid = seg[2];
      if ((method === "GET" || method === "HEAD") && cid) {
        if (!isCid(cid)) throw new HttpError(400, "bad_cid");
        const data = await this.blocks.get(cid);
        if (!data) throw new HttpError(404, "not_found");
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": data.length,
          "cache-control": "public, max-age=31536000, immutable",
        });
        return void res.end(method === "HEAD" ? undefined : data);
      }
      if (method === "PUT" && !cid) {
        const data = await this.body(req, MAX_BLOCK_SIZE);
        this.requirePublisher(req, path, data);
        const max = this.opts.maxStorageBytes;
        if (max !== undefined && (this.storedBytes ?? 0) + data.length > max) throw new HttpError(507, "storage_full");
        const expected = url.searchParams.get("cid");
        const fresh = !(expected && (await this.blocks.has(expected)));
        const stored = await this.blocks.put(data);
        if (expected && expected !== stored) {
          await this.blocks.delete(stored);
          throw new HttpError(400, "bad_hash", "block does not match the expected cid");
        }
        if (fresh) this.storedBytes = (this.storedBytes ?? 0) + data.length;
        return this.json(res, 200, { cid: stored });
      }
    }

    // POST /v1/challenge {cid, nonce}
    if (method === "POST" && seg[1] === "challenge" && seg.length === 2) {
      const b = this.parse(await this.body(req, 4096));
      if (!isCid(b.cid) || typeof b.nonce !== "string") throw new HttpError(400, "bad_challenge");
      const answer = await respondToChallenge(this.blocks, { cid: b.cid, nonce: b.nonce });
      if (!answer) throw new HttpError(404, "not_found");
      return this.json(res, 200, { answer });
    }

    // POST /v1/jobs {spec}
    if (method === "POST" && seg[1] === "jobs" && seg.length === 2) {
      const raw = await this.body(req, MAX_JSON);
      this.requirePublisher(req, path, raw);
      if (!this.opts.compute) throw new HttpError(501, "compute_disabled");
      const spec = this.parse(raw).spec;
      validateSpec(spec);
      const source = {
        get: async (cid: string) => {
          const local = await this.blocks.get(cid);
          if (local) return local;
          const peers = [...this.peers];
          if (!peers.length) return null;
          const fetched = await new MeshClient({ peers }).getBlock(cid);
          if (fetched) await this.blocks.put(fetched);
          return fetched;
        },
      };
      const { result } = await executeJob(spec, source, this.opts.identity, {
        sink: this.blocks,
        nodeMax: this.opts.maxJobLimits,
      });
      return this.json(res, 200, { result });
    }

    if (seg[1] === "logs") {
      // POST /v1/logs {genesis}
      if (method === "POST" && seg.length === 2) {
        const raw = await this.body(req, 16 * 1024);
        this.requirePublisher(req, path, raw);
        const id = await this.logs.register(this.parse(raw).genesis as never);
        return this.json(res, 200, { log: id });
      }
      const id = seg[2];
      if (!id) throw new HttpError(404, "not_found");
      const replica = await this.logs.get(id);
      if (!replica) throw new HttpError(404, "unknown_log");
      // GET /v1/logs/:id
      if (method === "GET" && seg.length === 3) {
        return this.json(res, 200, { genesis: replica.genesis, length: replica.entries.length, head: replica.head });
      }
      if (seg[3] === "entries" && seg.length === 4) {
        // GET /v1/logs/:id/entries?since=N
        if (method === "GET") {
          const since = Math.max(0, Number(url.searchParams.get("since") ?? 0) || 0);
          return this.json(res, 200, { entries: replica.since(since).slice(0, 1000) });
        }
        // POST /v1/logs/:id/entries {entries}: entries prove themselves (writer signature + hash chain)
        if (method === "POST") {
          const entries = this.parse(await this.body(req, MAX_JSON)).entries;
          if (!Array.isArray(entries)) throw new HttpError(400, "bad_entries");
          const added = await this.logs.append(id, entries as LogEntry[]);
          return this.json(res, 200, { added, length: replica.entries.length });
        }
      }
    }
    throw new HttpError(404, "not_found");
  }
}
