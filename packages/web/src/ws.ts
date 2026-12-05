import { type Identity } from "./crypto.js";
import { MeshError } from "./errors.js";
import { Frame, METHODS } from "./messages.js";
import { decodeMessage, encodeMessage, type Msg } from "./protobuf.js";
import { signRequest } from "./client.js";

/** RPC over a browser-native WebSocket to one node. Same protobuf frames as the TCP/WS transports. */
export class WsClient {
  private ws: WebSocket;
  private id = 1;
  private pending = new Map<number, { resolve: (m: Msg) => void; reject: (e: Error) => void }>();
  private ready: Promise<void>;

  constructor(
    url: string,
    private readonly identity?: Identity,
  ) {
    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!WS) throw new MeshError("no_websocket", "this runtime has no WebSocket");
    this.ws = new WS(url.replace(/\/+$/, "") + "/v1/ws", "perqz-mesh.v1");
    this.ws.binaryType = "arraybuffer";
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new MeshError("network", "websocket error"));
    });
    this.ws.onmessage = (ev: MessageEvent) => this.onFrame(new Uint8Array(ev.data as ArrayBuffer));
    this.ws.onclose = () => {
      for (const p of this.pending.values()) p.reject(new MeshError("network", "websocket closed"));
      this.pending.clear();
    };
  }

  private onFrame(bytes: Uint8Array) {
    let frame: Msg;
    try {
      frame = decodeMessage(Frame, bytes);
    } catch {
      return;
    }
    if (!frame.response) return;
    const waiter = this.pending.get(Number(frame.id));
    if (!waiter) return;
    this.pending.delete(Number(frame.id));
    const err = frame.error as { code?: string; message?: string } | undefined;
    if (err?.code) waiter.reject(new MeshError(err.code, err.message));
    else waiter.resolve(decodeMessage(METHODS[frame.method as string]!.response, frame.payload as Uint8Array));
  }

  async call(method: string, request: Msg = {}): Promise<Msg> {
    const def = METHODS[method];
    if (!def) throw new MeshError("unknown_method", method);
    await this.ready;
    const id = this.id++;
    const payload = encodeMessage(def.request, request);
    const frame: Msg = { id, method, payload };
    if (def.write) {
      if (!this.identity) throw new MeshError("identity_required", method);
      const h = await signRequest(this.identity, "RPC", `/v1/rpc/${method}`, payload);
      frame.auth = { key: h["x-pm-key"], ts: Number(h["x-pm-ts"]), sig: h["x-pm-sig"] };
    }
    return new Promise<Msg>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(encodeMessage(Frame, frame));
      } catch (e) {
        this.pending.delete(id);
        reject(new MeshError("network", (e as Error).message));
      }
    });
  }

  async putBlock(data: Uint8Array): Promise<string> {
    return (await this.call("PutBlock", { data })).cid as string;
  }
  async getBlock(cid: string): Promise<Uint8Array | null> {
    try {
      return (await this.call("GetBlock", { cid })).data as Uint8Array;
    } catch (e) {
      if (e instanceof MeshError && e.code === "not_found") return null;
      throw e;
    }
  }

  close(): void {
    this.ws.close();
  }
}
