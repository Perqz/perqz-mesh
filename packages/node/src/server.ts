import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Server as NetServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  canonicalBytes,
  fromUtf8,
  type Identity,
  isCid,
  MeshError,
  MESH_PROTOCOL_VERSION,
  nodeIdOf,
  utf8,
} from "@perqz/mesh-core";
import { FsBlockStore, MAX_BLOCK_SIZE, respondToChallenge } from "@perqz/mesh-storage";
import { executeJob, type JobLimits, validateSpec } from "@perqz/mesh-compute";
import {
  type AccelJobLimits,
  type AccelRunner,
  type AcceleratorCapability,
  executeAccelJob,
  matchNodeAccelerators,
  signAcceleratorCapability,
  type SignedAcceleratorCapability,
  validateAccelSpec,
  verifyAcceleratorCapability,
} from "@perqz/mesh-accelerate";
import type { LogEntry, LogGenesis } from "@perqz/mesh-db";
import {
  acceptWebSocket,
  answerWebRtcOffer,
  JanusRoom,
  listenTcp,
  type MessageChannel,
  type MqttClientLike,
  MqttRoom,
  type Msg,
  type PeerConnectionCtor,
  type RpcHandler,
  serveChannel,
  verifyRequest,
  wsChannel,
  WS_PROTOCOL,
} from "@perqz/mesh-wire";
import { FsLogStore } from "./logstore.js";
import { MeshClient } from "./client.js";
import { Membership } from "./membership.js";
import { Replicator } from "./replicator.js";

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
  /** Hardware accelerators (GPU, NPU, TPU, FPGA, other) offered by this node. */
  accelerators?: (AcceleratorCapability | SignedAcceleratorCapability)[];
  /** Execution backend for pm-accel-1 jobs (defaults to StubAccelRunner). */
  accelRunner?: AccelRunner;
  maxAccelJobLimits?: Partial<AccelJobLimits>;
  /** Maximum concurrent pm-accel-1 jobs on this node (defaults to total offered accelerator count). */
  maxConcurrentAccelJobs?: number;
  /** Stop accepting new blocks above this many bytes. */
  maxStorageBytes?: number;
  /** Other nodes (HTTP URLs), shared through Peers and used to fetch job inputs this node lacks. */
  peers?: string[];
  /** Address other nodes should use to reach this one. */
  publicUrl?: string;
  /** Also serve frames on a raw TCP port (length-prefixed protobuf). */
  tcpPort?: number;
  /** Accept WebRTC data channels (signalled with POST /v1/webrtc). Pass an RTCPeerConnection implementation. */
  webrtc?: { RTCPeerConnection: PeerConnectionCtor; iceServers?: { urls: string | string[] }[]; maxPeers?: number };
  /** Join a Janus text room and serve frames from its participants. */
  janus?: { url: string; room: number; RTCPeerConnection: PeerConnectionCtor; createRoom?: boolean; pin?: string };
  /** Join an MQTT room (broker relay) and serve frames from its participants. Pass a connected client. */
  mqtt?: { client: MqttClientLike; room?: string };
  /**
   * Gossip discovery: accept `POST /v1/peers` announcements and, in the background, announce this node to its
   * peers and learn theirs, so the overlay stays connected as nodes come and go. `true` uses the defaults.
   */
  discovery?: boolean | { intervalMs?: number; dropAfter?: number };
  /**
   * Automatic re-replication: in the background, keep each block and log this node holds on `factor` nodes,
   * healing under-replication when a node drops out. Needs discovery or a peer list to have nodes to copy to,
   * and this node's identity must be an accepted publisher on those nodes.
   */
  replication?: { factor?: number; intervalMs?: number; batch?: number };
}

const MAX_JSON = 4 * 1024 * 1024;
const STATUS: Record<string, number> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  unknown_log: 404,
  unknown_method: 404,
  too_large: 413,
  compute_disabled: 501,
  accel_disabled: 501,
  accel_runtime_unavailable: 501,
  accelerator_busy: 503,
  storage_full: 507,
  internal: 500,
};

const norm = (u: string) => (u || "").replace(/\/+$/, "");
const json = (v: unknown) => canonicalBytes(v);
const parseJson = (b: Uint8Array, what: string): unknown => {
  try {
    return JSON.parse(fromUtf8(b));
  } catch {
    throw new MeshError("bad_json", what);
  }
};

export class MeshNode {
  readonly blocks: FsBlockStore;
  readonly logs: FsLogStore;
  readonly nodeId: string;
  readonly accelerators: SignedAcceleratorCapability[];
  private server: Server | null = null;
  private tcp: NetServer | null = null;
  private janus: JanusRoom | null = null;
  private mqtt: MqttRoom | null = null;
  private channels = new Set<MessageChannel>();
  /** Live log subscribers: logId -> callbacks that receive newly appended entries. */
  private logSubs = new Map<string, Set<(entries: LogEntry[]) => void>>();
  private rtcPeers = 0;
  private peers: Set<string>;
  private storedBytes: number | null = null;
  private activeAccelJobs = 0;
  private readonly maxAccelSlots: number;
  private membership: Membership | null = null;
  private replicator: Replicator | null = null;
  url = "";
  tcpAddress = "";

  constructor(readonly opts: NodeOptions) {
    this.blocks = new FsBlockStore(join(opts.dataDir, "blocks"));
    this.logs = new FsLogStore(join(opts.dataDir, "logs"));
    this.nodeId = nodeIdOf(opts.identity.publicKey);
    this.peers = new Set(opts.peers ?? []);
    this.accelerators = (opts.accelerators ?? []).map((cap) =>
      verifyAcceleratorCapability(cap) ? cap : signAcceleratorCapability(opts.identity, cap),
    );
    this.maxAccelSlots = opts.maxConcurrentAccelJobs ?? this.accelerators.reduce((sum, a) => sum + a.count, 0);
  }

  // ---------------------------------------------------------------- lifecycle

  async start(): Promise<string> {
    this.storedBytes = await this.blocks.size();
    const host = this.opts.host ?? "127.0.0.1";
    this.server = createServer((req, res) => {
      this.handleHttp(req, res).catch((e) => this.fail(res, e));
    });
    this.server.on("upgrade", (req, socket, head) => {
      if (new URL(req.url ?? "/", "http://node").pathname !== "/v1/ws") return void socket.destroy();
      const conn = acceptWebSocket(req, socket, head, [WS_PROTOCOL]);
      if (conn) this.serve(wsChannel(conn));
    });
    await new Promise<void>((resolve) => this.server!.listen(this.opts.port ?? 0, host, resolve));
    const addr = this.server.address() as AddressInfo;
    const h = addr.family === "IPv6" ? `[${addr.address}]` : addr.address === "0.0.0.0" ? "127.0.0.1" : addr.address;
    this.url = this.opts.publicUrl ?? `http://${h}:${addr.port}`;
    if (this.opts.tcpPort !== undefined) {
      this.tcp = await listenTcp(this.opts.tcpPort, host, (c) => this.serve(c));
      const t = this.tcp.address() as AddressInfo;
      this.tcpAddress = `tcp://${h}:${t.port}`;
    }
    if (this.opts.janus) {
      const j = this.opts.janus;
      this.janus = await JanusRoom.join({ ...j, username: this.nodeId, display: `perqz-mesh ${this.nodeId}` });
      this.janus.onPeer((_u, channel) => this.serve(channel));
    }
    if (this.opts.mqtt) {
      const m = this.opts.mqtt;
      this.mqtt = await MqttRoom.join({ client: m.client, room: m.room, username: this.nodeId });
      this.mqtt.onPeer((_u, channel) => this.serve(channel));
    }
    if (this.opts.discovery) {
      const d = this.opts.discovery === true ? {} : this.opts.discovery;
      this.membership = new Membership({
        selfUrl: this.url,
        store: { list: () => [...this.peers], add: (u) => this.addPeer(u), remove: (u) => void this.peers.delete(norm(u)) },
        intervalMs: d.intervalMs,
        dropAfter: d.dropAfter,
      });
      this.membership.start();
    }
    if (this.opts.replication) {
      this.replicator = new Replicator(
        {
          nodeId: this.nodeId,
          identity: this.opts.identity,
          peerList: () => [...this.peers],
          blocks: { list: () => this.blocks.list(), get: (cid) => this.blocks.get(cid) },
          logs: {
            list: () => this.logs.list(),
            get: async (id) => {
              const r = await this.logs.get(id);
              return r ? { genesis: r.genesis, entries: r.entries } : null;
            },
          },
        },
        this.opts.replication,
      );
      this.replicator.start();
    }
    return this.url;
  }

  /** Run one gossip round and one replication sweep now (returns the sweep stats). For tests and operators. */
  async maintain(): Promise<{ checked: number; pushed: number; logs: number } | null> {
    await this.membership?.round();
    return (await this.replicator?.sweep()) ?? null;
  }

  async stop(): Promise<void> {
    this.membership?.stop();
    this.replicator?.stop();
    this.membership = null;
    this.replicator = null;
    for (const c of this.channels) c.close();
    this.channels.clear();
    await this.janus?.close().catch(() => undefined);
    this.janus = null;
    await this.mqtt?.close().catch(() => undefined);
    this.mqtt = null;
    const t = this.tcp;
    this.tcp = null;
    if (t) await new Promise<void>((resolve) => t.close(() => resolve()));
    const s = this.server;
    this.server = null;
    if (s) {
      s.closeAllConnections?.();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  }

  addPeer(url: string): boolean {
    const u = norm(url);
    if (!u || u === norm(this.url) || this.peers.has(u)) return false;
    this.peers.add(u);
    return true;
  }

  /** Serves mesh frames on any channel (used for WebSocket, TCP, WebRTC, Janus and MQTT). */
  serve(channel: MessageChannel) {
    this.channels.add(channel);
    channel.onClose(() => this.channels.delete(channel));
    serveChannel(channel, this.rpc, (_method, request, _caller, push) =>
      this.subscribeLog(String(request.log), Number(request.since) || 0, push),
    );
  }

  /** Registers a live subscriber for a log: sends the catch-up now, then pushes each later batch. */
  private subscribeLog(id: string, since: number, push: (r: Msg) => void): () => void {
    const send = (entries: LogEntry[]) => {
      if (entries.length) push({ entriesJson: entries.map(json) });
    };
    void this.getLog(id)
      .then((rep) => send(rep.since(since)))
      .catch(() => undefined);
    const set = this.logSubs.get(id) ?? new Set();
    set.add(send);
    this.logSubs.set(id, set);
    return () => {
      const s = this.logSubs.get(id);
      s?.delete(send);
      if (s && s.size === 0) this.logSubs.delete(id);
    };
  }

  private notifyLog(id: string, entries: LogEntry[]) {
    if (!entries.length) return;
    for (const push of this.logSubs.get(id) ?? []) {
      try {
        push(entries);
      } catch {
        /* a dead subscriber is cleaned up on channel close */
      }
    }
  }

  // ---------------------------------------------------------------- operations (one set, every transport)

  private requirePublisher(caller: string | null) {
    if (!caller) throw new MeshError("unauthorized", "missing or invalid request signature");
    const p = this.opts.publishers;
    if (p === "any" || caller === this.opts.identity.publicKey || (p ?? []).includes(caller)) return;
    throw new MeshError("forbidden", "this key may not publish to this node");
  }

  info() {
    return {
      protocol: MESH_PROTOCOL_VERSION,
      version: VERSION,
      nodeId: this.nodeId,
      publicKey: this.opts.identity.publicKey,
      storage: true,
      logs: true,
      compute: !!this.opts.compute,
      open: this.opts.publishers === "any",
      accelerators: this.accelerators,
      accelBusy: this.accelerators.length > 0 && this.activeAccelJobs >= this.maxAccelSlots,
      activeAccelJobs: this.activeAccelJobs,
    };
  }

  async getBlock(cid: string): Promise<Uint8Array> {
    if (!isCid(cid)) throw new MeshError("bad_cid");
    const data = await this.blocks.get(cid);
    if (!data) throw new MeshError("not_found", cid);
    return data;
  }

  async putBlock(data: Uint8Array, expected: string | null, caller: string | null): Promise<string> {
    this.requirePublisher(caller);
    if (data.length > MAX_BLOCK_SIZE) throw new MeshError("too_large");
    const max = this.opts.maxStorageBytes;
    if (max !== undefined && (this.storedBytes ?? 0) + data.length > max) throw new MeshError("storage_full");
    const fresh = !(expected && isCid(expected) && (await this.blocks.has(expected)));
    const stored = await this.blocks.put(data);
    if (expected && expected !== stored) {
      if (fresh) await this.blocks.delete(stored);
      throw new MeshError("bad_hash", "block does not match the expected cid");
    }
    if (fresh) this.storedBytes = (this.storedBytes ?? 0) + data.length;
    return stored;
  }

  async challenge(cid: string, nonce: string): Promise<string> {
    if (!isCid(cid) || typeof nonce !== "string" || nonce.length > 64) throw new MeshError("bad_challenge");
    const answer = await respondToChallenge(this.blocks, { cid, nonce });
    if (!answer) throw new MeshError("not_found", cid);
    return answer;
  }

  async runJob(spec: unknown, caller: string | null) {
    this.requirePublisher(caller);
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
    if (typeof spec === "object" && spec !== null && (spec as { abi?: unknown }).abi === "pm-accel-1") {
      if (!this.accelerators.length) throw new MeshError("accel_disabled", "no accelerators offered by this node");
      validateAccelSpec(spec);
      const matched = matchNodeAccelerators(this.accelerators, spec.accelerator)[0];
      if (!matched) throw new MeshError("accelerator_mismatch", "no offered accelerator satisfies job requirements");
      if (this.activeAccelJobs >= this.maxAccelSlots) {
        throw new MeshError("accelerator_busy", "all accelerator slots are busy");
      }
      this.activeAccelJobs++;
      try {
        const { result } = await executeAccelJob(spec, source, this.opts.identity, matched, {
          sink: this.blocks,
          nodeMax: this.opts.maxAccelJobLimits,
          runner: this.opts.accelRunner,
        });
        return result;
      } finally {
        this.activeAccelJobs--;
      }
    }
    if (!this.opts.compute) throw new MeshError("compute_disabled");
    validateSpec(spec);
    const { result } = await executeJob(spec, source, this.opts.identity, { sink: this.blocks, nodeMax: this.opts.maxJobLimits });
    return result;
  }

  async registerLog(genesis: unknown, caller: string | null): Promise<string> {
    this.requirePublisher(caller);
    return this.logs.register(genesis as LogGenesis);
  }

  async getLog(id: string) {
    const replica = await this.logs.get(id);
    if (!replica) throw new MeshError("unknown_log", id);
    return replica;
  }

  async appendEntries(id: string, entries: unknown): Promise<{ added: number; length: number }> {
    if (!Array.isArray(entries) || entries.length > 1000) throw new MeshError("bad_entries");
    const replica = await this.getLog(id);
    const before = replica.entries.length;
    const added = await this.logs.append(id, entries as LogEntry[]);
    if (added > 0) this.notifyLog(id, replica.since(before));
    return { added, length: replica.entries.length };
  }

  /** Framed transports (protobuf messages from mesh.proto). */
  readonly rpc: RpcHandler = async (method, r, caller): Promise<Msg> => {
    switch (method) {
      case "Info": {
        const i = this.info();
        return {
          protocol: i.protocol,
          version: i.version,
          nodeId: i.nodeId,
          publicKey: i.publicKey,
          storage: i.storage,
          logs: i.logs,
          compute: i.compute,
          open: i.open,
          acceleratorsJson: i.accelerators.map(json),
        };
      }
      case "Peers":
        return { peers: [...this.peers] };
      case "GetBlock":
        return { data: await this.getBlock(String(r.cid)) };
      case "PutBlock":
        return { cid: await this.putBlock(r.data as Uint8Array, (r.expectedCid as string) || null, caller) };
      case "Challenge":
        return { answer: await this.challenge(String(r.cid), String(r.nonce)) };
      case "RunJob":
        return { resultJson: json(await this.runJob(parseJson(r.specJson as Uint8Array, "specJson"), caller)) };
      case "RegisterLog":
        return { log: await this.registerLog(parseJson(r.genesisJson as Uint8Array, "genesisJson"), caller) };
      case "GetLog": {
        const rep = await this.getLog(String(r.log));
        return { genesisJson: json(rep.genesis), length: rep.entries.length, headJson: rep.head ? json(rep.head) : new Uint8Array(0) };
      }
      case "GetEntries": {
        const rep = await this.getLog(String(r.log));
        return { entriesJson: rep.since(Number(r.since) || 0).slice(0, 1000).map(json) };
      }
      case "AppendEntries":
        return this.appendEntries(
          String(r.log),
          (r.entriesJson as Uint8Array[]).map((b) => parseJson(b, "entriesJson")),
        );
      default:
        throw new MeshError("unknown_method", method);
    }
  };

  // ---------------------------------------------------------------- HTTP

  private async body(req: IncomingMessage, limit: number): Promise<Uint8Array> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) throw new MeshError("too_large");
      parts.push(chunk as Buffer);
    }
    return new Uint8Array(Buffer.concat(parts));
  }

  private send(res: ServerResponse, status: number, value: unknown) {
    const b = utf8(JSON.stringify(value));
    res.writeHead(status, { "content-type": "application/json", "content-length": b.length });
    res.end(b);
  }

  private fail(res: ServerResponse, e: unknown) {
    if (res.headersSent) return void res.destroy();
    if (e instanceof MeshError) return this.send(res, STATUS[e.code] ?? 400, { error: e.code, message: e.message });
    this.send(res, 500, { error: "internal" });
  }

  private obj(b: Uint8Array): Record<string, unknown> {
    const v = parseJson(b, "body");
    if (typeof v !== "object" || v === null) throw new MeshError("bad_json");
    return v as Record<string, unknown>;
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://node");
    const path = url.pathname + url.search;
    const method = req.method ?? "GET";
    const seg = url.pathname.split("/").filter(Boolean);
    if (seg[0] !== "v1") throw new MeshError("not_found");
    const caller = (body: Uint8Array) => verifyRequest(req.headers, method, path, body);

    if (method === "GET" && seg[1] === "info" && seg.length === 2) {
      const i = this.info();
      return this.send(res, 200, {
        ...i,
        capabilities: { storage: i.storage, logs: i.logs, compute: i.compute, accelerate: i.accelerators.length > 0 },
        tcp: this.tcpAddress || undefined,
      });
    }
    if (seg[1] === "peers" && seg.length === 2) {
      if (method === "GET") return this.send(res, 200, { peers: [...this.peers] });
      // A node announces itself here so discovery is mutual; only accepted while discovery is enabled.
      if (method === "POST") {
        if (!this.opts.discovery) throw new MeshError("not_found", "discovery is off on this node");
        const url = this.obj(await this.body(req, 4096)).url;
        if (typeof url !== "string" || !/^https?:\/\/[^\s]+$/.test(url)) throw new MeshError("bad_peer", "url must be http(s)");
        const added = this.addPeer(url);
        return this.send(res, 200, { added, peers: this.peers.size });
      }
    }

    if (seg[1] === "blocks") {
      const cid = seg[2];
      if ((method === "GET" || method === "HEAD") && cid && seg.length === 3) {
        const data = await this.getBlock(cid);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": data.length,
          "cache-control": "public, max-age=31536000, immutable",
        });
        return void res.end(method === "HEAD" ? undefined : data);
      }
      if (method === "PUT" && !cid) {
        const data = await this.body(req, MAX_BLOCK_SIZE);
        return this.send(res, 200, { cid: await this.putBlock(data, url.searchParams.get("cid"), caller(data)) });
      }
    }
    if (method === "POST" && seg[1] === "challenge" && seg.length === 2) {
      const b = this.obj(await this.body(req, 4096));
      return this.send(res, 200, { answer: await this.challenge(String(b.cid), String(b.nonce)) });
    }
    if (method === "POST" && seg[1] === "jobs" && seg.length === 2) {
      const raw = await this.body(req, MAX_JSON);
      return this.send(res, 200, { result: await this.runJob(this.obj(raw).spec, caller(raw)) });
    }
    if (method === "POST" && seg[1] === "webrtc" && seg.length === 2) {
      const w = this.opts.webrtc;
      if (!w) throw new MeshError("not_found", "webrtc is not enabled on this node");
      if (this.rtcPeers >= (w.maxPeers ?? 64)) throw new MeshError("busy", "too many webrtc peers");
      const offer = this.obj(await this.body(req, 64 * 1024)).offer;
      if (typeof offer !== "string") throw new MeshError("bad_offer");
      const pc = new w.RTCPeerConnection({ iceServers: w.iceServers });
      this.rtcPeers++;
      const { answer, channel } = await answerWebRtcOffer(pc, offer);
      const giveUp = setTimeout(() => pc.close(), 30_000);
      void channel.then((c) => {
        clearTimeout(giveUp);
        c.onClose(() => {
          this.rtcPeers--;
          pc.close();
        });
        this.serve(c);
      });
      return this.send(res, 200, { answer });
    }
    if (seg[1] === "logs") {
      if (method === "POST" && seg.length === 2) {
        const raw = await this.body(req, 16 * 1024);
        return this.send(res, 200, { log: await this.registerLog(this.obj(raw).genesis, caller(raw)) });
      }
      const id = seg[2];
      if (!id) throw new MeshError("not_found");
      if (method === "GET" && seg.length === 3) {
        const rep = await this.getLog(id);
        return this.send(res, 200, { genesis: rep.genesis, length: rep.entries.length, head: rep.head });
      }
      if (seg[3] === "entries" && seg.length === 4) {
        if (method === "GET") {
          const rep = await this.getLog(id);
          const since = Math.max(0, Number(url.searchParams.get("since") ?? 0) || 0);
          return this.send(res, 200, { entries: rep.since(since).slice(0, 1000) });
        }
        if (method === "POST") {
          return this.send(res, 200, await this.appendEntries(id, this.obj(await this.body(req, MAX_JSON)).entries));
        }
      }
    }
    throw new MeshError("not_found");
  }
}
