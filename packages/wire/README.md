# @perqz/mesh-wire

The Perqz Mesh wire protocol for JavaScript: a dependency-free protobuf codec for
[`mesh.proto`](https://github.com/sankar2389/perqz-mesh/blob/main/proto/perqz/mesh/v1/mesh.proto), request/response
frames, and transports for TCP, WebSocket (client and server), WebRTC data channels and Janus text rooms.
Apache-2.0.

```ts
import { connectTcp, connectWebSocket, wsChannel, RpcClient, createWebRtcOffer, JanusRoom } from "@perqz/mesh-wire";

const rpc = new RpcClient(await connectTcp("127.0.0.1", 4802), identity);
await rpc.putBlock(new TextEncoder().encode("hello"));
```
