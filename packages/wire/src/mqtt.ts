import { MeshError } from "@perqz/mesh-core";
import { ChannelEvents, fragmenting, type MessageChannel } from "./channel.js";

/**
 * Mesh frames through an MQTT broker. Useful for devices that cannot run a server or hold a direct
 * connection but can keep one outbound link to a broker (IoT, constrained hardware): every participant
 * subscribes to its own inbox topic and publishes frames to another participant's inbox. The broker only
 * relays bytes — frames still carry their own ed25519 signatures and sealed blocks stay ciphertext, so the
 * broker is untrusted, exactly like the Janus relay.
 *
 * Topics under `perqz-mesh/v1/<room>`:
 *   - `/n/<username>`  one participant's inbox (frames addressed to it)
 *   - `/p/<username>`  retained presence marker (non-empty = online)
 *
 * Inbox payloads are `uint16-BE(senderLen) | sender(utf8) | piece`, where `piece` is a fragment (brokers
 * cap message size, so frames are split like the Janus/WebRTC transports).
 */

const PIECE = 128 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** The minimal MQTT client surface this transport needs; `connectMqtt` adapts the `mqtt` package to it. */
export interface MqttClientLike {
  subscribe(topic: string): void;
  publish(topic: string, payload: Uint8Array, opts?: { retain?: boolean }): void;
  onMessage(cb: (topic: string, payload: Uint8Array) => void): void;
  onClose(cb: () => void): void;
  end(): void;
}

export interface MqttRoomOptions {
  client: MqttClientLike;
  /** Shared namespace; all participants in the same room can reach each other. Default `"default"`. */
  room?: string;
  /** This participant's name (a node uses its nodeId; a client may use any unique id). */
  username: string;
}

const base = (room: string) => `perqz-mesh/v1/${room}`;
/** Retained presence topic for one participant — set as the MQTT last-will (empty, retained) for crash cleanup. */
export function mqttPresenceTopic(room: string, username: string): string {
  return `${base(room)}/p/${username}`;
}
const inboxTopic = (room: string, username: string) => `${base(room)}/n/${username}`;

function packInbox(sender: string, piece: Uint8Array): Uint8Array {
  const s = enc.encode(sender);
  if (s.length > 0xffff) throw new MeshError("invalid", "mqtt username too long");
  const out = new Uint8Array(2 + s.length + piece.length);
  out[0] = (s.length >> 8) & 0xff;
  out[1] = s.length & 0xff;
  out.set(s, 2);
  out.set(piece, 2 + s.length);
  return out;
}

function unpackInbox(payload: Uint8Array): { sender: string; piece: Uint8Array } | null {
  if (payload.length < 2) return null;
  const len = (payload[0]! << 8) | payload[1]!;
  if (payload.length < 2 + len) return null;
  return { sender: dec.decode(payload.subarray(2, 2 + len)), piece: payload.subarray(2 + len) };
}

export class MqttRoom {
  private readonly room: string;
  private peers = new Map<string, { raw: ChannelEvents; channel: MessageChannel }>();
  private peerListeners: ((username: string, channel: MessageChannel) => void)[] = [];
  private members = new Set<string>();
  private closed = false;

  private constructor(private readonly opts: MqttRoomOptions) {
    this.room = opts.room ?? "default";
  }

  static async join(opts: MqttRoomOptions): Promise<MqttRoom> {
    const room = new MqttRoom(opts);
    await room.connect();
    return room;
  }

  private async connect() {
    const { client, username } = this.opts;
    client.onMessage((topic, payload) => this.onMessage(topic, payload));
    client.onClose(() => this.shutdown());
    client.subscribe(inboxTopic(this.room, username));
    client.subscribe(`${base(this.room)}/p/+`);
    // Birth: announce presence (retained). The matching last-will should clear it on an ungraceful drop.
    client.publish(mqttPresenceTopic(this.room, username), enc.encode("1"), { retain: true });
    this.members.add(username);
  }

  private onMessage(topic: string, payload: Uint8Array) {
    const presencePrefix = `${base(this.room)}/p/`;
    if (topic.startsWith(presencePrefix)) {
      const who = topic.slice(presencePrefix.length);
      if (payload.length === 0) {
        this.members.delete(who);
        this.peers.get(who)?.raw.emitClose();
        this.peers.delete(who);
      } else {
        this.members.add(who);
      }
      return;
    }
    if (topic !== inboxTopic(this.room, this.opts.username)) return;
    const msg = unpackInbox(payload);
    if (!msg || msg.sender === this.opts.username) return;
    const isNew = !this.peers.has(msg.sender);
    const peer = this.peer(msg.sender);
    if (isNew) {
      this.members.add(msg.sender);
      for (const cb of this.peerListeners) cb(msg.sender, peer.channel);
    }
    peer.raw.emitMessage(msg.piece.slice());
  }

  private peer(username: string) {
    let p = this.peers.get(username);
    if (p) return p;
    const raw = new ChannelEvents();
    const inner: MessageChannel = {
      send: (piece) => {
        if (this.closed) throw new MeshError("closed", "mqtt room closed");
        this.opts.client.publish(inboxTopic(this.room, username), packInbox(this.opts.username, piece));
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

  /** A channel to one participant (by username / nodeId). */
  channelTo(username: string): MessageChannel {
    return this.peer(username).channel;
  }

  /** Called when a participant this one has not talked to yet sends a frame. */
  onPeer(cb: (username: string, channel: MessageChannel) => void) {
    this.peerListeners.push(cb);
  }

  /** Other participants currently marked present in the room. */
  participants(): string[] {
    return [...this.members].filter((u) => u !== this.opts.username);
  }

  private shutdown() {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.peers.values()) p.raw.emitClose();
    this.peers.clear();
  }

  async close() {
    try {
      // Clear retained presence so stale "online" markers do not linger.
      this.opts.client.publish(mqttPresenceTopic(this.room, this.opts.username), new Uint8Array(0), { retain: true });
    } finally {
      this.shutdown();
      this.opts.client.end();
    }
  }
}

/**
 * Connects to an MQTT broker and adapts the `mqtt` package to {@link MqttClientLike}. The package is an
 * optional dependency (like `node-datachannel` for WebRTC/Janus): install it with `npm install mqtt`.
 * Pass `will` (normally the presence topic, empty + retained) so the broker clears presence on a crash.
 */
export async function connectMqtt(
  url: string,
  opts: {
    username?: string;
    password?: string;
    clientId?: string;
    will?: { topic: string; payload: Uint8Array; retain?: boolean };
    connectTimeoutMs?: number;
  } = {},
): Promise<MqttClientLike> {
  let mod: { connect?: (url: string, o?: unknown) => MqttJsClient; default?: { connect?: (url: string, o?: unknown) => MqttJsClient } };
  try {
    mod = (await import("mqtt" as string)) as typeof mod;
  } catch {
    throw new MeshError("mqtt_unavailable", "MQTT transport needs the 'mqtt' package: npm install mqtt");
  }
  const connect = mod.connect ?? mod.default?.connect;
  if (!connect) throw new MeshError("mqtt_unavailable", "the installed 'mqtt' package has no connect()");
  const client = connect(url, {
    username: opts.username,
    password: opts.password,
    clientId: opts.clientId,
    will: opts.will
      ? { topic: opts.will.topic, payload: Buffer.from(opts.will.payload), retain: opts.will.retain ?? false, qos: 1 }
      : undefined,
  });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new MeshError("timeout", "mqtt connect timed out")), opts.connectTimeoutMs ?? 15_000);
    client.on("connect", () => {
      clearTimeout(t);
      resolve();
    });
    client.on("error", (e: Error) => {
      clearTimeout(t);
      reject(e instanceof MeshError ? e : new MeshError("mqtt_error", e.message));
    });
  });
  return {
    subscribe: (topic) => client.subscribe(topic, { qos: 1 }),
    publish: (topic, payload, o) => client.publish(topic, Buffer.from(payload), { qos: 1, retain: o?.retain ?? false }),
    onMessage: (cb) => client.on("message", (topic: string, payload: Uint8Array) => cb(topic, new Uint8Array(payload))),
    onClose: (cb) => client.on("close", cb),
    end: () => client.end(),
  };
}

/** The slice of the `mqtt` package's client used here (avoids a type dependency on the optional package). */
interface MqttJsClient {
  subscribe(topic: string, opts?: unknown): void;
  publish(topic: string, payload: Uint8Array, opts?: unknown): void;
  on(event: "connect" | "close", cb: () => void): void;
  on(event: "error", cb: (e: Error) => void): void;
  on(event: "message", cb: (topic: string, payload: Uint8Array) => void): void;
  end(): void;
}
