import { connect, createServer, type Server, type Socket } from "node:net";
import { MeshError } from "@perqz/mesh-core";
import { ChannelEvents, type MessageChannel } from "./channel.js";
import { encodeUvarint } from "./protobuf.js";

export const MAX_FRAME = 8 * 1024 * 1024;

/** Frames on a TCP stream: each message is prefixed with its length as an unsigned LEB128 varint. */
export function tcpChannel(socket: Socket, maxFrame = MAX_FRAME): MessageChannel {
  const ev = new ChannelEvents();
  let buf: Buffer = Buffer.alloc(0);
  socket.setNoDelay(true);
  socket.on("data", (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      let len = 0;
      let mult = 1;
      let i = 0;
      let done = false;
      for (; i < buf.length && i < 5; i++) {
        const b = buf[i]!;
        len += (b & 0x7f) * mult;
        mult *= 128;
        if (!(b & 0x80)) {
          done = true;
          i++;
          break;
        }
      }
      if (!done) {
        if (buf.length >= 5) socket.destroy(new MeshError("bad_frame", "length prefix too long"));
        return;
      }
      if (len > maxFrame) return void socket.destroy(new MeshError("frame_too_large", String(len)));
      if (buf.length < i + len) return;
      const msg = new Uint8Array(buf.subarray(i, i + len));
      buf = buf.subarray(i + len);
      ev.emitMessage(msg);
    }
  });
  socket.on("close", () => ev.emitClose());
  socket.on("error", () => socket.destroy());
  return {
    send(data) {
      if (data.length > maxFrame) throw new MeshError("frame_too_large", String(data.length));
      socket.write(Buffer.concat([encodeUvarint(data.length), data]));
    },
    close: () => socket.end(),
    onMessage: (cb) => ev.onMessage(cb),
    onClose: (cb) => ev.onClose(cb),
  };
}

export function listenTcp(port: number, host: string, onChannel: (c: MessageChannel) => void): Promise<Server> {
  const server = createServer((socket) => onChannel(tcpChannel(socket)));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

export function connectTcp(host: string, port: number, timeoutMs = 10_000): Promise<MessageChannel> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const timer = setTimeout(() => socket.destroy(new MeshError("timeout", "tcp connect")), timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(tcpChannel(socket));
    });
    socket.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
