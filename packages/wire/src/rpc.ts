import { type Identity, MeshError } from "@perqz/mesh-core";
import { signRequest, verifyRequest } from "./auth.js";
import type { MessageChannel } from "./channel.js";
import { Frame, METHODS } from "./messages.js";
import { decodeMessage, encodeMessage, type Msg } from "./protobuf.js";

export interface FrameData {
  id: number;
  method: string;
  payload: Uint8Array;
  auth?: { key: string; ts: number; sig: string };
  error?: { code: string; message: string };
  response: boolean;
}

export const encodeFrame = (f: FrameData) => encodeMessage(Frame, f as unknown as Msg);
export const decodeFrame = (b: Uint8Array) => decodeMessage(Frame, b) as unknown as FrameData;

export const rpcPath = (method: string) => `/v1/rpc/${method}`;

/** Something that answers mesh requests (a MeshNode's service). `caller` is the verified signer, or null. */
export type RpcHandler = (method: string, request: Msg, caller: string | null) => Promise<Msg>;

/** Serves mesh requests arriving on a channel. */
export function serveChannel(channel: MessageChannel, handler: RpcHandler): void {
  channel.onMessage(async (bytes) => {
    let frame: FrameData;
    try {
      frame = decodeFrame(bytes);
    } catch {
      return; // not a frame: ignore
    }
    if (frame.response) return;
    const reply = (part: Partial<FrameData>) => {
      try {
        channel.send(encodeFrame({ id: frame.id, method: frame.method, payload: new Uint8Array(0), response: true, ...part }));
      } catch {
        /* channel closed */
      }
    };
    const def = METHODS[frame.method];
    if (!def) return reply({ error: { code: "unknown_method", message: frame.method } });
    try {
      let caller: string | null = null;
      if (frame.auth) {
        caller = verifyRequest(
          { "x-pm-key": frame.auth.key, "x-pm-ts": String(frame.auth.ts), "x-pm-sig": frame.auth.sig },
          "RPC",
          rpcPath(frame.method),
          frame.payload,
        );
        if (!caller) throw new MeshError("unauthorized", "invalid or expired request signature");
      }
      const request = decodeMessage(def.request, frame.payload);
      const response = await handler(frame.method, request, caller);
      reply({ payload: encodeMessage(def.response, response) });
    } catch (e) {
      const code = e instanceof MeshError ? e.code : ((e as { code?: string }).code ?? "internal");
      reply({ error: { code, message: e instanceof Error ? e.message : String(e) } });
    }
  });
}

/** Calls mesh methods over a channel; writes are signed with `identity`. */
export class RpcClient {
  private nextId = 1;
  private waiting = new Map<number, { resolve: (m: Msg) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  constructor(
    readonly channel: MessageChannel,
    private readonly identity?: Identity,
    private readonly timeoutMs = 30_000,
  ) {
    channel.onMessage((bytes) => {
      let f: FrameData;
      try {
        f = decodeFrame(bytes);
      } catch {
        return;
      }
      if (!f.response) return;
      const w = this.waiting.get(f.id);
      if (!w) return;
      this.waiting.delete(f.id);
      clearTimeout(w.timer);
      if (f.error) return w.reject(new MeshError(f.error.code, f.error.message));
      try {
        w.resolve(decodeMessage(METHODS[f.method]!.response, f.payload));
      } catch (e) {
        w.reject(e as Error);
      }
    });
    channel.onClose(() => {
      for (const [id, w] of this.waiting) {
        clearTimeout(w.timer);
        w.reject(new MeshError("closed", "channel closed"));
        this.waiting.delete(id);
      }
    });
  }

  call<T extends Msg = Msg>(method: string, request: Msg = {}): Promise<T> {
    const def = METHODS[method];
    if (!def) return Promise.reject(new MeshError("unknown_method", method));
    const payload = encodeMessage(def.request, request);
    const id = this.nextId++;
    let auth: FrameData["auth"];
    if (def.write) {
      if (!this.identity) return Promise.reject(new MeshError("identity_required", `${method} needs an identity`));
      const h = signRequest(this.identity, "RPC", rpcPath(method), payload);
      auth = { key: h["x-pm-key"]!, ts: Number(h["x-pm-ts"]), sig: h["x-pm-sig"]! };
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new MeshError("timeout", `${method} took longer than ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.waiting.set(id, { resolve: resolve as (m: Msg) => void, reject, timer });
      try {
        this.channel.send(encodeFrame({ id, method, payload, auth, response: false }));
      } catch (e) {
        clearTimeout(timer);
        this.waiting.delete(id);
        reject(new MeshError("closed", (e as Error).message));
      }
    });
  }

  // Typed helpers
  info() {
    return this.call<{ protocol: number; version: string; nodeId: string; publicKey: string; compute: boolean }>("Info");
  }
  async getBlock(cid: string): Promise<Uint8Array | null> {
    try {
      return (await this.call<{ data: Uint8Array }>("GetBlock", { cid })).data;
    } catch (e) {
      if ((e as MeshError).code === "not_found") return null;
      throw e;
    }
  }
  async putBlock(data: Uint8Array): Promise<string> {
    return (await this.call<{ cid: string }>("PutBlock", { data })).cid;
  }
  close() {
    this.channel.close();
  }
}
