import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Duplex } from "node:stream";
import { MeshError } from "@perqz/mesh-core";
import { ChannelEvents, type MessageChannel } from "./channel.js";

/** Subprotocol name for mesh frames over WebSocket: one binary message = one Frame. */
export const WS_PROTOCOL = "perqz-mesh.v1";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 16 * 1024 * 1024;

/** A minimal RFC 6455 WebSocket connection (text, binary, ping/pong, close, fragmentation). No dependencies. */
export class WsConnection {
  private buf: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0;
  private closed = false;
  private listeners: { message: ((data: Uint8Array, text: boolean) => void)[]; close: (() => void)[] } = { message: [], close: [] };
  readonly protocol: string;

  constructor(
    private readonly socket: Duplex,
    private readonly isClient: boolean,
    head: Buffer | undefined,
    protocol = "",
  ) {
    this.protocol = protocol;
    socket.on("data", (d: Buffer) => this.onData(d));
    socket.on("close", () => this.finish());
    socket.on("error", () => this.finish());
    if (head?.length) this.onData(head);
  }

  on(event: "message", cb: (data: Uint8Array, text: boolean) => void): void;
  on(event: "close", cb: () => void): void;
  on(event: "message" | "close", cb: never) {
    (this.listeners[event] as unknown[]).push(cb);
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    for (const cb of this.listeners.close) cb();
  }

  private onData(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0]!;
      const b1 = this.buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let at = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) return this.fail(1009);
        len = Number(big);
        at = 10;
      }
      if (masked === this.isClient) return this.fail(1002); // clients must mask, servers must not
      const maskAt = at;
      if (masked) at += 4;
      if (this.buf.length < at + len) return;
      const payload = Buffer.from(this.buf.subarray(at, at + len));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i]! ^= this.buf[maskAt + (i & 3)]!;
      this.buf = this.buf.subarray(at + len);
      this.onFrame(fin, opcode, payload);
      if (this.closed) return;
    }
  }

  private onFrame(fin: boolean, opcode: number, payload: Buffer) {
    if (opcode === 8) {
      this.writeFrame(8, payload.subarray(0, 2));
      this.socket.end();
      return this.finish();
    }
    if (opcode === 9) return this.writeFrame(10, payload);
    if (opcode === 10) return;
    if (opcode === 1 || opcode === 2) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
    } else if (opcode === 0) {
      this.fragments.push(payload);
    } else return this.fail(1002);
    if (this.fragments.reduce((n, f) => n + f.length, 0) > MAX_MESSAGE) return this.fail(1009);
    if (!fin) return;
    const data = new Uint8Array(Buffer.concat(this.fragments));
    this.fragments = [];
    for (const cb of this.listeners.message) cb(data, this.fragmentOpcode === 1);
  }

  private fail(code: number) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code);
    this.writeFrame(8, b);
    this.socket.destroy();
    this.finish();
  }

  private writeFrame(opcode: number, payload: Uint8Array) {
    if (this.socket.destroyed) return;
    const len = payload.length;
    const header: number[] = [0x80 | opcode];
    const maskBit = this.isClient ? 0x80 : 0;
    if (len < 126) header.push(maskBit | len);
    else if (len < 65536) header.push(maskBit | 126, len >> 8, len & 255);
    else {
      header.push(maskBit | 127);
      const big = Buffer.alloc(8);
      big.writeBigUInt64BE(BigInt(len));
      header.push(...big);
    }
    let body = Buffer.from(payload);
    if (this.isClient) {
      const mask = randomBytes(4);
      header.push(...mask);
      body = Buffer.from(payload);
      for (let i = 0; i < body.length; i++) body[i]! ^= mask[i & 3]!;
    }
    this.socket.write(Buffer.concat([Buffer.from(header), body]));
  }

  sendBinary(data: Uint8Array) {
    if (this.closed) throw new MeshError("closed", "websocket closed");
    this.writeFrame(2, data);
  }
  sendText(text: string) {
    if (this.closed) throw new MeshError("closed", "websocket closed");
    this.writeFrame(1, Buffer.from(text, "utf8"));
  }
  close() {
    if (this.closed) return;
    this.writeFrame(8, Buffer.from([0x03, 0xe8]));
    this.socket.end();
    this.finish();
  }
}

const acceptKey = (key: string) => createHash("sha1").update(key + GUID).digest("base64");

/** Server side: completes an HTTP upgrade. Returns null (and answers 400) when it is not a valid WebSocket request. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer, protocols: string[] = [WS_PROTOCOL]): WsConnection | null {
  const key = req.headers["sec-websocket-key"];
  if (req.headers.upgrade?.toLowerCase() !== "websocket" || typeof key !== "string" || req.headers["sec-websocket-version"] !== "13") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return null;
  }
  const offered = String(req.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const chosen = offered.find((p) => protocols.includes(p)) ?? "";
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    ...(chosen ? [`Sec-WebSocket-Protocol: ${chosen}`] : []),
  ];
  socket.write(lines.join("\r\n") + "\r\n\r\n");
  return new WsConnection(socket, false, head, chosen);
}

/** Client side: opens ws:// or wss:// with optional subprotocols. */
export function connectWebSocket(url: string, protocols: string[] = [WS_PROTOCOL], timeoutMs = 10_000): Promise<WsConnection> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const key = randomBytes(16).toString("base64");
    const req = (u.protocol === "wss:" ? httpsRequest : httpRequest)({
      hostname: u.hostname,
      port: u.port || (u.protocol === "wss:" ? 443 : 80),
      path: u.pathname + u.search,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
        ...(protocols.length ? { "Sec-WebSocket-Protocol": protocols.join(", ") } : {}),
      },
      timeout: timeoutMs,
    });
    req.once("upgrade", (res, socket, head) => {
      if (res.headers["sec-websocket-accept"] !== acceptKey(key)) {
        socket.destroy();
        return reject(new MeshError("ws_handshake", "bad Sec-WebSocket-Accept"));
      }
      resolve(new WsConnection(socket, true, head, String(res.headers["sec-websocket-protocol"] ?? "")));
    });
    req.once("response", (res) => reject(new MeshError("ws_handshake", `HTTP ${res.statusCode}`)));
    req.once("timeout", () => req.destroy(new MeshError("timeout", "websocket connect")));
    req.once("error", reject);
    req.end();
  });
}

/** Mesh frames over a WsConnection (binary messages). */
export function wsChannel(conn: WsConnection): MessageChannel {
  const ev = new ChannelEvents();
  conn.on("message", (data, text) => {
    if (!text) ev.emitMessage(data);
  });
  conn.on("close", () => ev.emitClose());
  return { send: (d) => conn.sendBinary(d), close: () => conn.close(), onMessage: (cb) => ev.onMessage(cb), onClose: (cb) => ev.onClose(cb) };
}

/** Mesh frames over a standard (browser, Deno, Bun, Node 22+) WebSocket object. */
export interface StandardWebSocket {
  binaryType: string;
  send(data: Uint8Array): void;
  close(): void;
  addEventListener(type: "message" | "close", cb: (e: { data?: unknown }) => void): void;
}
export function fromWebSocket(ws: StandardWebSocket): MessageChannel {
  const ev = new ChannelEvents();
  ws.binaryType = "arraybuffer";
  ws.addEventListener("message", (e) => {
    if (e.data instanceof ArrayBuffer) ev.emitMessage(new Uint8Array(e.data));
  });
  ws.addEventListener("close", () => ev.emitClose());
  return { send: (d) => ws.send(d), close: () => ws.close(), onMessage: (cb) => ev.onMessage(cb), onClose: (cb) => ev.onClose(cb) };
}
