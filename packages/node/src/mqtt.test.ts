import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cidOf, generateIdentity, utf8 } from "@perqz/mesh-core";
import { type MqttClientLike, MqttRoom, RpcClient } from "@perqz/mesh-wire";
import { MeshNode } from "./index.js";

/**
 * A tiny in-process MQTT broker: enough of the client surface MqttRoom uses (subscribe, publish,
 * retained messages, single-level `+` wildcard, message/close callbacks) to relay between two clients.
 * It is not a real broker — it stands in for one so the transport can be tested without a network broker
 * or the optional `mqtt` package.
 */
function fakeBroker() {
  const subs: { client: FakeClient; filter: string }[] = [];
  const retained = new Map<string, Uint8Array>();
  const matches = (filter: string, topic: string) => {
    const f = filter.split("/");
    const t = topic.split("/");
    if (f.length !== t.length) return false;
    return f.every((seg, i) => seg === "+" || seg === t[i]);
  };
  class FakeClient implements MqttClientLike {
    private msgCbs: ((t: string, p: Uint8Array) => void)[] = [];
    private closeCbs: (() => void)[] = [];
    ended = false;
    subscribe(topic: string) {
      subs.push({ client: this, filter: topic });
      for (const [t, p] of retained) if (matches(topic, t)) this.deliver(t, p);
    }
    publish(topic: string, payload: Uint8Array, opts?: { retain?: boolean }) {
      if (opts?.retain) {
        if (payload.length === 0) retained.delete(topic);
        else retained.set(topic, payload.slice());
      }
      for (const s of subs) if (!s.client.ended && matches(s.filter, topic)) s.client.deliver(topic, payload.slice());
    }
    private deliver(t: string, p: Uint8Array) {
      queueMicrotask(() => {
        if (!this.ended) for (const cb of this.msgCbs) cb(t, p);
      });
    }
    onMessage(cb: (t: string, p: Uint8Array) => void) {
      this.msgCbs.push(cb);
    }
    onClose(cb: () => void) {
      this.closeCbs.push(cb);
    }
    end() {
      if (this.ended) return;
      this.ended = true;
      for (const cb of this.closeCbs) cb();
    }
  }
  return { connect: () => new FakeClient() as MqttClientLike };
}

test("mqtt transport: a node serves storage over a broker and a client reads it back", async () => {
  const broker = fakeBroker();
  const clientIdentity = generateIdentity();
  const dir = await mkdtemp(join(tmpdir(), "mesh-mqtt-"));
  const node = new MeshNode({
    dataDir: dir,
    identity: generateIdentity(),
    port: 0,
    publishers: [clientIdentity.publicKey],
    mqtt: { client: broker.connect(), room: "test" },
  });
  await node.start();
  after(() => node.stop());

  const room = await MqttRoom.join({ client: broker.connect(), room: "test", username: "client-a" });
  after(() => room.close());
  const rpc = new RpcClient(room.channelTo(node.nodeId), clientIdentity);

  const info = await rpc.info();
  assert.ok(info.nodeId.startsWith("pmn"), "Info over MQTT returns the node id");

  const data = utf8("hello over mqtt");
  const cid = await rpc.putBlock(data);
  assert.equal(cid, cidOf(data), "PutBlock (a signed write) is accepted and content-addressed");

  const back = await rpc.getBlock(cid);
  assert.deepEqual(back, data, "GetBlock returns the bytes stored over the broker");

  assert.deepEqual(back && cidOf(back), cid, "round-tripped block verifies");

  // Presence: the node announced itself (retained), and the node saw the client after its first frame.
  assert.ok(room.participants().includes(node.nodeId), "client sees the node in the room");
});

test("mqtt transport: a block larger than one broker message round-trips via fragmenting", async () => {
  const broker = fakeBroker();
  const clientIdentity = generateIdentity();
  const dir = await mkdtemp(join(tmpdir(), "mesh-mqtt-big-"));
  const node = new MeshNode({
    dataDir: dir,
    identity: generateIdentity(),
    port: 0,
    publishers: [clientIdentity.publicKey],
    mqtt: { client: broker.connect(), room: "big" },
  });
  await node.start();
  after(() => node.stop());

  const room = await MqttRoom.join({ client: broker.connect(), room: "big", username: "client-b" });
  after(() => room.close());
  const rpc = new RpcClient(room.channelTo(node.nodeId), clientIdentity);

  const data = new Uint8Array(300 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7) & 0xff;
  const cid = await rpc.putBlock(data);
  const back = await rpc.getBlock(cid);
  assert.deepEqual(back, data, "a 300 KiB block survives being split into pieces and reassembled");
});
