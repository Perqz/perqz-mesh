import { randomBytes } from "node:crypto";
import { MeshError } from "@perqz/mesh-core";
import { ChannelEvents, fragmenting, type MessageChannel } from "./channel.js";
import type { DataChannelLike, PeerConnectionCtor, PeerConnectionLike } from "./webrtc.js";
import { connectWebSocket, type WsConnection } from "./ws.js";

/**
 * Mesh frames through a Janus WebRTC server (janus.plugin.textroom). Useful when peers cannot reach each other
 * directly: every peer opens one WebRTC data channel to Janus, joins a room, and Janus relays messages
 * between named participants. Frames are split into pieces and sent base64-encoded as "pm1:<base64>" text.
 */
export interface JanusRoomOptions {
  /** Janus WebSocket API, e.g. ws://janus.example:8188 */
  url: string;
  room: number;
  /** This peer's name in the room (a node uses its nodeId). */
  username: string;
  display?: string;
  RTCPeerConnection: PeerConnectionCtor;
  iceServers?: { urls: string | string[] }[];
  /** Create the room if it does not exist. */
  createRoom?: boolean;
  /** Room secret or pin, if the room has one. */
  pin?: string;
  timeoutMs?: number;
}

const PIECE = 8 * 1024;
const PREFIX = "pm1:";
const tx = () => randomBytes(9).toString("base64url");

type JanusMsg = Record<string, unknown> & { janus?: string; transaction?: string };

export class JanusRoom {
  private ws!: WsConnection;
  private sessionId = 0;
  private handleId = 0;
  private pc!: PeerConnectionLike;
  private dc!: DataChannelLike;
  private keepalive?: NodeJS.Timeout;
  private pending = new Map<string, { resolve: (m: JanusMsg) => void; reject: (e: Error) => void; wantEvent: boolean }>();
  private dcPending = new Map<string, { resolve: (m: JanusMsg) => void; reject: (e: Error) => void }>();
  private peers = new Map<string, { raw: ChannelEvents; channel: MessageChannel }>();
  private peerListeners: ((username: string, channel: MessageChannel) => void)[] = [];
  private members = new Set<string>();
  private constructor(readonly opts: JanusRoomOptions) {}

  static async join(opts: JanusRoomOptions): Promise<JanusRoom> {
    const room = new JanusRoom(opts);
    await room.connect();
    return room;
  }

  private send(msg: JanusMsg, wantEvent = false): Promise<JanusMsg> {
    const transaction = tx();
    const body: JanusMsg = { ...msg, transaction };
    if (this.sessionId) body.session_id = this.sessionId;
    if (this.handleId && msg.janus !== "create" && msg.janus !== "attach" && msg.janus !== "keepalive") body.handle_id = this.handleId;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(transaction);
        reject(new MeshError("timeout", `janus ${msg.janus}`));
      }, this.opts.timeoutMs ?? 15_000);
      this.pending.set(transaction, {
        resolve: (m) => {
          clearTimeout(t);
          resolve(m);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        },
        wantEvent,
      });
      this.ws.sendText(JSON.stringify(body));
    });
  }

  private onJanus(m: JanusMsg) {
    const p = m.transaction ? this.pending.get(m.transaction) : undefined;
    if (!p) return;
    if (m.janus === "ack" && p.wantEvent) return;
    this.pending.delete(m.transaction!);
    if (m.janus === "error") {
      const err = m.error as { code?: number; reason?: string } | undefined;
      return p.reject(new MeshError("janus_error", `${err?.code}: ${err?.reason}`));
    }
    const data = (m.plugindata as { data?: { error?: string; error_code?: number } } | undefined)?.data;
    if (data?.error) return p.reject(new MeshError("janus_error", `${data.error_code}: ${data.error}`));
    p.resolve(m);
  }

  private dcRequest(msg: Record<string, unknown>): Promise<JanusMsg> {
    const transaction = tx();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.dcPending.delete(transaction);
        reject(new MeshError("timeout", `textroom ${String(msg.textroom)}`));
      }, this.opts.timeoutMs ?? 15_000);
      this.dcPending.set(transaction, {
        resolve: (m) => {
          clearTimeout(t);
          resolve(m);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
      this.dc.send(JSON.stringify({ ...msg, transaction }));
    });
  }

  private onRoomMessage(raw: string) {
    let m: JanusMsg & { textroom?: string; from?: string; text?: string; username?: string };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.transaction && this.dcPending.has(m.transaction)) {
      const p = this.dcPending.get(m.transaction)!;
      this.dcPending.delete(m.transaction);
      if (m.textroom === "error") return p.reject(new MeshError("janus_error", `${String(m.error_code)}: ${String(m.error)}`));
      return p.resolve(m);
    }
    if (m.textroom === "join" && m.username) this.members.add(m.username);
    if (m.textroom === "leave" && m.username) {
      this.members.delete(m.username);
      this.peers.get(m.username)?.raw.emitClose();
      this.peers.delete(m.username);
    }
    if (m.textroom === "message" && m.from && typeof m.text === "string" && m.text.startsWith(PREFIX)) {
      const isNew = !this.peers.has(m.from);
      const peer = this.peer(m.from);
      if (isNew) for (const cb of this.peerListeners) cb(m.from, peer.channel);
      peer.raw.emitMessage(new Uint8Array(Buffer.from(m.text.slice(PREFIX.length), "base64")));
    }
  }

  private async connect() {
    const { url, RTCPeerConnection } = this.opts;
    this.ws = await connectWebSocket(url, ["janus-protocol"], this.opts.timeoutMs);
    this.ws.on("message", (data, text) => {
      if (!text) return;
      try {
        this.onJanus(JSON.parse(Buffer.from(data).toString("utf8")));
      } catch {
        /* ignore */
      }
    });
    this.ws.on("close", () => this.shutdown());
    this.sessionId = Number(((await this.send({ janus: "create" })).data as { id: number }).id);
    this.keepalive = setInterval(() => void this.send({ janus: "keepalive" }).catch(() => undefined), 25_000);
    this.keepalive.unref?.();
    this.handleId = Number(((await this.send({ janus: "attach", plugin: "janus.plugin.textroom" })).data as { id: number }).id);

    const setup = await this.send({ janus: "message", body: { request: "setup" } }, true);
    const offer = setup.jsep as { type: string; sdp: string } | undefined;
    if (!offer) throw new MeshError("janus_error", "no offer from textroom setup");

    this.pc = new RTCPeerConnection({ iceServers: this.opts.iceServers });
    const opened = new Promise<DataChannelLike>((resolve, reject) => {
      const t = setTimeout(() => reject(new MeshError("timeout", "janus data channel did not open")), this.opts.timeoutMs ?? 15_000);
      const use = (dc: DataChannelLike) => {
        const done = () => {
          clearTimeout(t);
          resolve(dc);
        };
        if (dc.readyState === "open") done();
        else dc.onopen = done;
      };
      this.pc.ondatachannel = (e) => use(e.channel);
      void Promise.resolve().then(() => use(this.pc.createDataChannel("JanusDataChannel")));
    });
    await this.pc.setRemoteDescription(offer);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await new Promise<void>((resolve) => {
      if (this.pc.iceGatheringState === "complete") return resolve();
      const t = setTimeout(resolve, 5000);
      this.pc.onicegatheringstatechange = () => {
        if (this.pc.iceGatheringState === "complete") {
          clearTimeout(t);
          resolve();
        }
      };
    });
    await this.send({ janus: "message", body: { request: "ack" }, jsep: { type: "answer", sdp: this.pc.localDescription!.sdp } }, true);

    this.dc = await opened;
    this.dc.onmessage = (e) => {
      if (typeof e.data === "string") this.onRoomMessage(e.data);
      else if (e.data instanceof ArrayBuffer) this.onRoomMessage(Buffer.from(e.data).toString("utf8"));
    };
    this.dc.onclose = () => this.shutdown();

    const { room, username, display, pin, createRoom } = this.opts;
    if (createRoom) {
      // 418 = room already exists
      await this.dcRequest({ textroom: "create", room, permanent: false, is_private: true }).catch((e: MeshError) => {
        if (!e.message.includes("418")) throw e;
      });
    }
    const joined = await this.dcRequest({ textroom: "join", room, username, display: display ?? username, pin });
    for (const p of (joined.participants as { username: string }[] | undefined) ?? []) this.members.add(p.username);
  }

  private peer(username: string) {
    let p = this.peers.get(username);
    if (p) return p;
    const raw = new ChannelEvents();
    const inner: MessageChannel = {
      send: (piece) => {
        this.dc.send(
          JSON.stringify({
            textroom: "message",
            transaction: tx(),
            room: this.opts.room,
            to: username,
            text: PREFIX + Buffer.from(piece).toString("base64"),
            ack: false,
          }),
        );
      },
      close: () => {
        raw.emitClose();
        this.peers.delete(username);
      },
      onMessage: (cb) => raw.onMessage(cb),
      onClose: (cb) => raw.onClose(cb),
    };
    p = { raw, channel: fragmenting(inner, PIECE) };
    this.peers.set(username, p);
    return p;
  }

  /** A channel to one participant (by username). */
  channelTo(username: string): MessageChannel {
    return this.peer(username).channel;
  }

  /** Called when a participant this peer has not talked to yet sends a message. */
  onPeer(cb: (username: string, channel: MessageChannel) => void) {
    this.peerListeners.push(cb);
  }

  participants(): string[] {
    return [...this.members].filter((u) => u !== this.opts.username);
  }

  private shutdown() {
    if (this.keepalive) clearInterval(this.keepalive);
    this.keepalive = undefined;
    for (const p of this.peers.values()) p.raw.emitClose();
    this.peers.clear();
    for (const p of this.pending.values()) p.reject(new MeshError("closed", "janus connection closed"));
    this.pending.clear();
  }

  async close() {
    try {
      this.dc?.send(JSON.stringify({ textroom: "leave", room: this.opts.room, transaction: tx() }));
      await this.send({ janus: "destroy" }).catch(() => undefined);
    } finally {
      this.shutdown();
      this.pc?.close();
      this.ws?.close();
    }
  }
}
