import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, cidOf, generateIdentity, MeshError, utf8 } from "@perqz/mesh-core";
import { uppercaseModule } from "@perqz/mesh-compute";
import { createLog, LogWriter } from "@perqz/mesh-db";
import { completeWebRtcOffer, createWebRtcOffer, type PeerConnectionCtor, RpcClient } from "@perqz/mesh-wire";
import { connectNode, MeshNode } from "./index.js";

const publisher = generateIdentity();
const cleanup: Array<() => Promise<void> | void> = [];
after(async () => {
  for (const c of cleanup.reverse()) await c();
});

async function polyfill(): Promise<PeerConnectionCtor | null> {
  try {
    const m = (await import("node-datachannel/polyfill" as string)) as { RTCPeerConnection: PeerConnectionCtor };
    return m.RTCPeerConnection;
  } catch {
    return null;
  }
}

async function exercise(rpc: RpcClient, label: string) {
  const info = await rpc.info();
  assert.equal(info.protocol, 1, label);
  const block = utf8(`block over ${label}`);
  const cid = await rpc.putBlock(block);
  assert.equal(cid, cidOf(block));
  assert.deepEqual(await rpc.getBlock(cid), block);
  // a large block crosses fragment / frame boundaries
  const big = new Uint8Array(300_000).map((_, i) => (i * 7) & 255);
  assert.equal(await rpc.putBlock(big), cidOf(big));
  assert.deepEqual(await rpc.getBlock(cidOf(big)), big);
  // job
  const module = await rpc.putBlock(uppercaseModule());
  const input = await rpc.putBlock(utf8("frames"));
  const { resultJson } = await rpc.call<{ resultJson: Uint8Array }>("RunJob", {
    specJson: canonicalBytes({ v: 1, abi: "pm-wasm-1", module, input }),
  });
  const result = JSON.parse(Buffer.from(resultJson).toString());
  assert.equal(Buffer.from((await rpc.getBlock(result.output))!).toString(), "FRAMES");
  // log
  const { genesis, key } = createLog(publisher, `log-${label}`);
  const { log } = await rpc.call<{ log: string }>("RegisterLog", { genesisJson: canonicalBytes(genesis) });
  const w = new LogWriter(publisher, genesis, key);
  const entries = [w.append([{ t: "a", k: "1", v: 1 }]), w.append([{ t: "a", k: "2", v: 2 }])];
  const appended = await rpc.call<{ added: number }>("AppendEntries", { log, entriesJson: entries.map((e) => canonicalBytes(e)) });
  assert.equal(appended.added, 2);
  const got = await rpc.call<{ entriesJson: Uint8Array[] }>("GetEntries", { log, since: 1 });
  assert.equal(got.entriesJson.length, 1);
  // refusals travel as error codes
  await assert.rejects(new RpcClient(rpc.channel, generateIdentity()).putBlock(utf8("x")), (e: MeshError) => e.code === "forbidden");
}

test("one node serves HTTP, TCP, WebSocket and WebRTC with the same operations", async () => {
  const RTCPeerConnection = await polyfill();
  const node = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "pm-tx-")),
    identity: generateIdentity(),
    publishers: [publisher.publicKey],
    compute: true,
    tcpPort: 0,
    webrtc: RTCPeerConnection ? { RTCPeerConnection } : undefined,
  });
  await node.start();
  cleanup.push(() => node.stop());

  const tcp = await connectNode(node.tcpAddress, publisher);
  cleanup.push(() => tcp.close());
  await exercise(tcp, "tcp");

  const ws = await connectNode(node.url.replace("http", "ws"), publisher);
  cleanup.push(() => ws.close());
  await exercise(ws, "websocket");

  if (!RTCPeerConnection) return; // node-datachannel not installed: WebRTC part skipped
  const pc = new RTCPeerConnection();
  cleanup.push(() => pc.close());
  const { offer, channel } = await createWebRtcOffer(pc);
  const res = await fetch(`${node.url}/v1/webrtc`, { method: "POST", body: JSON.stringify({ offer }) });
  assert.equal(res.status, 200);
  await completeWebRtcOffer(pc, ((await res.json()) as { answer: string }).answer);
  const rtc = new RpcClient(await channel, publisher);
  await exercise(rtc, "webrtc");
});
