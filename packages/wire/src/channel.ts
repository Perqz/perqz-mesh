/** A two-way message pipe. Every transport (TCP, WebSocket, WebRTC, Janus) is adapted to this. */
export interface MessageChannel {
  send(data: Uint8Array): void;
  close(): void;
  onMessage(cb: (data: Uint8Array) => void): void;
  onClose(cb: () => void): void;
}

/** Simple listener lists for channel implementations. */
export class ChannelEvents {
  private msg: ((d: Uint8Array) => void)[] = [];
  private closed: (() => void)[] = [];
  private isClosed = false;
  private queue: Uint8Array[] = [];
  onMessage(cb: (d: Uint8Array) => void) {
    this.msg.push(cb);
    const q = this.queue;
    this.queue = [];
    for (const d of q) cb(d);
  }
  onClose(cb: () => void) {
    if (this.isClosed) cb();
    else this.closed.push(cb);
  }
  emitMessage(d: Uint8Array) {
    if (this.msg.length === 0) this.queue.push(d);
    else for (const cb of this.msg) cb(d);
  }
  emitClose() {
    if (this.isClosed) return;
    this.isClosed = true;
    for (const cb of this.closed) cb();
  }
  get closedNow() {
    return this.isClosed;
  }
}

/** Two connected in-memory channels (tests, same-process wiring). */
export function channelPair(): [MessageChannel, MessageChannel] {
  const a = new ChannelEvents();
  const b = new ChannelEvents();
  const mk = (self: ChannelEvents, other: ChannelEvents): MessageChannel => ({
    send: (d) => {
      if (self.closedNow) throw new Error("channel closed");
      queueMicrotask(() => other.emitMessage(d.slice()));
    },
    close: () => {
      self.emitClose();
      other.emitClose();
    },
    onMessage: (cb) => self.onMessage(cb),
    onClose: (cb) => self.onClose(cb),
  });
  return [mk(a, b), mk(b, a)];
}

/**
 * Splits messages for transports with small message limits (WebRTC data channels, Janus text rooms).
 * Each piece starts with one byte: 1 = more pieces follow, 0 = last piece.
 */
export function fragmenting(inner: MessageChannel, maxMessageSize = 16 * 1024, maxAssembled = 8 * 1024 * 1024): MessageChannel {
  const ev = new ChannelEvents();
  let pending: Uint8Array[] = [];
  let pendingSize = 0;
  inner.onMessage((piece) => {
    if (piece.length < 1) return;
    pending.push(piece.subarray(1));
    pendingSize += piece.length - 1;
    if (pendingSize > maxAssembled) {
      pending = [];
      pendingSize = 0;
      inner.close();
      return;
    }
    if (piece[0] === 0) {
      const out = new Uint8Array(pendingSize);
      let at = 0;
      for (const p of pending) {
        out.set(p, at);
        at += p.length;
      }
      pending = [];
      pendingSize = 0;
      ev.emitMessage(out);
    }
  });
  inner.onClose(() => ev.emitClose());
  const room = maxMessageSize - 1;
  return {
    send(data) {
      if (data.length === 0) return inner.send(Uint8Array.of(0));
      for (let at = 0; at < data.length; at += room) {
        const part = data.subarray(at, at + room);
        const piece = new Uint8Array(part.length + 1);
        piece[0] = at + room < data.length ? 1 : 0;
        piece.set(part, 1);
        inner.send(piece);
      }
    },
    close: () => inner.close(),
    onMessage: (cb) => ev.onMessage(cb),
    onClose: (cb) => ev.onClose(cb),
  };
}
