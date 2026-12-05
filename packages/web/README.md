# @perqz/mesh-web

Perqz Mesh for the browser. Pure Web platform — **Web Crypto, `fetch` and `WebSocket`** — with **no Node and
no dependencies**. Every signing, hashing and sealing call is `async` (Web Crypto is async), but the bytes are
identical to the Node core and every other language, so a browser and a server agree on every content ID,
signature and sealed block.

```ts
import { MeshClient, generateIdentity, randomKey, WsClient } from "@perqz/mesh-web";

const me = await generateIdentity();
const mesh = new MeshClient({ peers: ["https://node.example"], identity: me });

const key = randomKey();
const file = await mesh.addFile(new TextEncoder().encode("hello"), { key }); // sealed in the browser
const back = await mesh.readFile(file.root, { key });

// real-time over a WebSocket
const ws = new WsClient("wss://node.example", me);
const cid = await ws.putBlock(new Uint8Array([1, 2, 3]));
```

What's here: content IDs and canonical JSON, identities and signed objects, AES-256-GCM sealing, files and
storage proofs, encrypted single-writer logs, the protobuf frame codec, a `fetch` client (`MeshClient`, also a
`BlockSource`/`BlockSink`) and a native-`WebSocket` client (`WsClient`).

Needs a secure context (HTTPS or `localhost`) for Web Crypto, and a runtime with Ed25519 in Web Crypto —
Chrome/Edge 137+, Safari 17+, Firefox 129+, Node 20+ (`--experimental-websocket` for the `WsClient` on Node 20).

TCP, WebRTC and Janus live in `@perqz/mesh` (Node). `@perqz/mesh-web` is the browser-only subset.
