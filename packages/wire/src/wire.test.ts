import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { generateIdentity, MeshError } from "@perqz/mesh-core";
import {
  acceptWebSocket,
  channelPair,
  connectWebSocket,
  decodeFrame,
  decodeMessage,
  encodeFrame,
  encodeMessage,
  fragmenting,
  METHODS,
  RpcClient,
  serveChannel,
} from "./index.js";

test("protobuf round trip, defaults, repeated, nested and unknown fields", () => {
  const def = METHODS.AppendEntries!;
  const msg = { log: "pm1abc", entriesJson: [new Uint8Array([1, 2]), new Uint8Array([3])] };
  assert.deepEqual(decodeMessage(def.request, encodeMessage(def.request, msg)), msg);
  assert.deepEqual(decodeMessage(METHODS.Info!.response, new Uint8Array(0)), {
    protocol: 0, version: "", nodeId: "", publicKey: "", storage: false, logs: false, compute: false, open: false, acceleratorsJson: [],
  });
  const f = { id: 300, method: "PutBlock", payload: new Uint8Array([9]), auth: { key: "k", ts: 1733500000000, sig: "s" }, response: false };
  const back = decodeFrame(encodeFrame(f));
  assert.equal(back.id, 300);
  assert.equal(back.auth!.ts, 1733500000000);
  // a field this version does not know (no 15, varint) is skipped
  const withUnknown = new Uint8Array([...encodeFrame(f), 0x78, 0x01]);
  assert.equal(decodeFrame(withUnknown).method, "PutBlock");
  // known encoding: field 1 varint 150 -> 08 96 01
  assert.deepEqual([...encodeMessage([{ no: 1, name: "a", type: "uint64" }], { a: 150 })], [0x08, 0x96, 0x01]);
});

test("fragmenting splits and reassembles", async () => {
  const [a, b] = channelPair();
  const fa = fragmenting(a, 10);
  const fb = fragmenting(b, 10);
  const got: Uint8Array[] = [];
  fb.onMessage((d) => got.push(d));
  const big = new Uint8Array(95).map((_, i) => i);
  fa.send(big);
  fa.send(new Uint8Array(0));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(got[0], big);
  assert.equal(got[1]!.length, 0);
});

test("rpc: calls, errors, signed writes", async () => {
  const [server, client] = channelPair();
  const me = generateIdentity();
  serveChannel(server, async (method, req, caller) => {
    if (method === "PutBlock") {
      assert.equal(caller, me.publicKey);
      return { cid: "pm1x" };
    }
    if (method === "GetBlock") throw new MeshError("not_found", String(req.cid));
    return { protocol: 1, version: "t", nodeId: "n", publicKey: "p" };
  });
  const rpc = new RpcClient(client, me);
  assert.equal((await rpc.info()).version, "t");
  assert.equal(await rpc.getBlock("pm1nope"), null);
  assert.equal(await rpc.putBlock(new Uint8Array([1])), "pm1x");
  await assert.rejects(new RpcClient(client).putBlock(new Uint8Array([1])), (e: MeshError) => e.code === "identity_required");
  await assert.rejects(rpc.call("Nope"), (e: MeshError) => e.code === "unknown_method");
});

test("websocket: binary, text, large and fragmented messages", async () => {
  const server = createServer();
  server.on("upgrade", (req, socket, head) => {
    const conn = acceptWebSocket(req, socket, head, ["echo"]);
    conn?.on("message", (d, text) => (text ? conn.sendText(Buffer.from(d).toString().toUpperCase()) : conn.sendBinary(d)));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const ws = await connectWebSocket(`ws://127.0.0.1:${port}/`, ["echo"]);
  assert.equal(ws.protocol, "echo");
  const replies: Array<[Uint8Array, boolean]> = [];
  ws.on("message", (d, t) => replies.push([d, t]));
  ws.sendText("hello");
  const big = new Uint8Array(200_000).map((_, i) => i & 255);
  ws.sendBinary(big);
  ws.sendBinary(new Uint8Array([1, 2, 3]));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(Buffer.from(replies[0]![0]).toString(), "HELLO");
  assert.ok(replies[0]![1]);
  assert.deepEqual(replies[1]![0], big);
  assert.deepEqual([...replies[2]![0]], [1, 2, 3]);
  ws.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
