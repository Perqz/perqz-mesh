import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cidOf, generateIdentity, utf8 } from "@perqz/mesh-core";
import { acceptWebSocket, type DataChannelLike, JanusRoom, type PeerConnectionCtor, RpcClient } from "@perqz/mesh-wire";
import { MeshNode } from "./index.js";

/**
 * A small stand-in for a Janus server: the WebSocket API (create, attach, message/setup, ack, keepalive,
 * destroy) and janus.plugin.textroom (create, join, message with `to`, leave), relayed over real WebRTC data
 * channels. Written from the Janus documentation; it is not Janus itself.
 */
async function mockJanus(RTCPeerConnection: PeerConnectionCtor) {
  const rooms = new Map<number, Map<string, DataChannelLike>>([[1234, new Map()]]);
  const server = createServer();
  const pcs: { close(): void }[] = [];
  let ids = 1000;
  server.on("upgrade", (req, socket, head) => {
    const ws = acceptWebSocket(req, socket, head, ["janus-protocol"]);
    if (!ws) return;
    const reply = (m: object) => ws.sendText(JSON.stringify(m));
    let pc: InstanceType<PeerConnectionCtor> | null = null;
    ws.on("message", async (data) => {
      const m = JSON.parse(Buffer.from(data).toString());
      const t = m.transaction;
      if (m.janus === "create" || m.janus === "attach") return reply({ janus: "success", transaction: t, data: { id: ids++ } });
      if (m.janus === "keepalive") return reply({ janus: "ack", transaction: t });
      if (m.janus === "destroy") return reply({ janus: "success", transaction: t });
      if (m.janus !== "message") return reply({ janus: "error", transaction: t, error: { code: 456, reason: "unknown" } });
      reply({ janus: "ack", transaction: t });
      if (m.body.request === "setup") {
        pc = new RTCPeerConnection();
        pcs.push(pc);
        const serveDc = (dc: DataChannelLike) => {
          let me = "";
          let room = 0;
          dc.onmessage = (e) => {
            const r = JSON.parse(String(e.data));
            const safeSend = (ch: DataChannelLike, payload: string) => {
              try {
                ch.send(payload);
              } catch {
                /* channel already closing/closed */
              }
            };
            const ok = (extra: object = {}) => safeSend(dc, JSON.stringify({ textroom: "success", transaction: r.transaction, ...extra }));
            const err = (code: number, error: string) =>
              safeSend(dc, JSON.stringify({ textroom: "error", transaction: r.transaction, error_code: code, error }));
            if (r.textroom === "create") {
              if (rooms.has(r.room)) return err(418, "Room exists");
              rooms.set(r.room, new Map());
              return ok({ room: r.room });
            }
            const members = rooms.get(r.room);
            if (!members) return err(417, "No such room");
            if (r.textroom === "join") {
              me = r.username;
              room = r.room;
              const participants = [...members.keys()].map((u) => ({ username: u, display: u }));
              for (const other of members.values()) safeSend(other, JSON.stringify({ textroom: "join", room, username: me, display: r.display }));
              members.set(me, dc);
              return ok({ participants });
            }
            if (r.textroom === "message") {
              const target = members.get(r.to);
              if (!target) return r.ack === false ? undefined : err(421, "No such user");
              safeSend(target, JSON.stringify({ textroom: "message", room, from: me, date: new Date().toISOString(), text: r.text, whisper: true }));
              if (r.ack !== false) ok();
              return;
            }
            if (r.textroom === "leave") {
              members.delete(me);
              for (const other of members.values()) safeSend(other, JSON.stringify({ textroom: "leave", room, username: me }));
            }
          };
        };
        pc.ondatachannel = (e) => serveDc(e.channel);
        const own = pc.createDataChannel("JanusDataChannel");
        own.onopen = () => serveDc(own);
        await pc.setLocalDescription(await pc.createOffer());
        await new Promise<void>((resolve) => {
          if (pc!.iceGatheringState === "complete") return resolve();
          pc!.onicegatheringstatechange = () => pc!.iceGatheringState === "complete" && resolve();
          setTimeout(resolve, 3000);
        });
        reply({
          janus: "event",
          transaction: t,
          plugindata: { plugin: "janus.plugin.textroom", data: { textroom: "event", result: "ok" } },
          jsep: { type: "offer", sdp: pc.localDescription!.sdp },
        });
      } else if (m.body.request === "ack") {
        await pc!.setRemoteDescription(m.jsep);
        reply({ janus: "event", transaction: t, plugindata: { plugin: "janus.plugin.textroom", data: { textroom: "event", result: "ok" } } });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      for (const pc of pcs) pc.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

const cleanup: Array<() => Promise<void> | void> = [];
after(async () => {
  for (const c of cleanup.reverse()) await c();
});

test("frames relayed through a Janus text room reach a node and back", async (t) => {
  let RTCPeerConnection: PeerConnectionCtor;
  try {
    RTCPeerConnection = ((await import("node-datachannel/polyfill" as string)) as { RTCPeerConnection: PeerConnectionCtor }).RTCPeerConnection;
  } catch {
    return t.skip("node-datachannel not installed");
  }
  const janus = await mockJanus(RTCPeerConnection);
  const publisher = generateIdentity();
  const node = new MeshNode({
    dataDir: await mkdtemp(join(tmpdir(), "pm-janus-")),
    identity: generateIdentity(),
    publishers: [publisher.publicKey],
    janus: { url: janus.url, room: 1234, RTCPeerConnection },
  });
  await node.start();
  const room = await JanusRoom.join({ url: janus.url, room: 1234, username: "client-1", RTCPeerConnection });
  try {
    assert.deepEqual(room.participants(), [node.nodeId]);

    const rpc = new RpcClient(room.channelTo(node.nodeId), publisher);
    assert.equal((await rpc.info()).nodeId, node.nodeId);
    const big = new Uint8Array(100_000).map((_, i) => (i * 13) & 255); // 13 pieces each way
    assert.equal(await rpc.putBlock(big), cidOf(big));
    assert.deepEqual(await rpc.getBlock(cidOf(big)), big);
    assert.equal(await rpc.getBlock(cidOf(utf8("missing"))), null);
  } finally {
    await room.close().catch(() => undefined);
    await node.stop().catch(() => undefined);
    await janus.close().catch(() => undefined);
  }
});
