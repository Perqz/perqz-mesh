import { MeshError, type Identity } from "@perqz/mesh-core";
import { connectTcp, connectWebSocket, RpcClient, wsChannel } from "@perqz/mesh-wire";

/**
 * Opens a framed connection to one node: "tcp://host:port", "ws://host:port/v1/ws" or "wss://...".
 * (For WebRTC use createWebRtcOffer + POST /v1/webrtc; for Janus use JanusRoom.)
 */
export async function connectNode(address: string, identity?: Identity, timeoutMs?: number): Promise<RpcClient> {
  const u = new URL(address);
  if (u.protocol === "tcp:") return new RpcClient(await connectTcp(u.hostname, Number(u.port), timeoutMs), identity, timeoutMs);
  if (u.protocol === "ws:" || u.protocol === "wss:") {
    if (u.pathname === "/" || u.pathname === "") u.pathname = "/v1/ws";
    return new RpcClient(wsChannel(await connectWebSocket(u.toString(), undefined, timeoutMs)), identity, timeoutMs);
  }
  throw new MeshError("bad_address", `unsupported scheme ${u.protocol} (use tcp:, ws: or wss:)`);
}
