// Browser build against a live node over HTTP (fetch) and WebSocket. Needs PM_LIVE_SEED/PM_LIVE_HTTP/PM_LIVE_WS;
// skipped otherwise. Node provides global fetch and (with --experimental-websocket on Node 20) WebSocket,
// the same APIs browsers expose.
import assert from "node:assert/strict";
import test from "node:test";
import { addFile, answerChallenge, cidOf, createLog, identityFromSeed, logIdOf, LogWriter, materialize, MeshClient, tablesToObject, WsClient } from "../dist/index.js";

const seed = process.env.PM_LIVE_SEED, http = process.env.PM_LIVE_HTTP, wsUrl = process.env.PM_LIVE_WS;
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));
const utf8 = (s) => new TextEncoder().encode(s);

test("browser build against a live node (HTTP + WebSocket)", { skip: !(seed && http && wsUrl) }, async () => {
  const id = await identityFromSeed(unhex(seed));
  const mesh = new MeshClient({ peers: [http], identity: id, replication: 1 });
  const info = await mesh.info();
  assert.ok(typeof info.nodeId === "string" && info.nodeId.startsWith("pmn"));

  const data = new Uint8Array(300_000).map((_, i) => (i * 31 + 7) & 255);
  const key = createLog(id, "x").key;
  const file = await mesh.addFile(data, { key });
  assert.deepEqual(await mesh.readFile(file.root, { key }), data);
  const block = await mesh.get(file.blocks[1]);
  const { nonce, answer } = await mesh.challenge(http, file.blocks[1]);
  assert.equal(await answerChallenge(block, nonce), answer);

  const { genesis, key: lkey } = createLog(id, "web-live");
  assert.equal(await mesh.registerLog(genesis), 1);
  const w = new LogWriter(id, genesis, lkey);
  const es = [await w.append([{ t: "k", k: "a", v: 1 }]), await w.append([{ t: "k", k: "b", v: 2 }])];
  assert.equal(await mesh.pushEntries(await logIdOf(genesis), es), 1);
  assert.equal(JSON.stringify(tablesToObject(await materialize(genesis, await mesh.fetchLog(genesis), lkey))), JSON.stringify({ k: { a: 1, b: 2 } }));

  const ws = new WsClient(wsUrl, id);
  const cid = await ws.putBlock(utf8("web over ws"));
  assert.equal(cid, await cidOf(utf8("web over ws")));
  assert.deepEqual(await ws.getBlock(cid), utf8("web over ws"));
  assert.equal(await ws.getBlock(await cidOf(utf8("missing-web"))), null);
  ws.close();
});
