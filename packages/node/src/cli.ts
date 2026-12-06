#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { b64url, fromB64url, nodeIdOf, randomKey } from "@perqz/mesh-core";
import type { JobSpec } from "@perqz/mesh-compute";
import { connectMqtt, type MqttClientLike, mqttPresenceTopic, type PeerConnectionCtor } from "@perqz/mesh-wire";
import { MeshClient } from "./client.js";
import { defaultIdentityPath, loadOrCreateIdentity } from "./identityFile.js";
import { MeshNode, VERSION } from "./server.js";

const HELP = `perqz-mesh ${VERSION}: content-addressed storage, checked compute and encrypted log replicas

Usage:
  perqz-mesh id                                    show (or create) your identity
  perqz-mesh node [--port 4737] [--host 127.0.0.1] [--data ./mesh-data]
                  [--publisher <publicKey>]... [--open] [--compute]
                  [--peer <url>]... [--public-url <url>] [--max-storage-mb <n>]
                  [--tcp-port <n>] [--webrtc] [--janus <ws-url> --janus-room <n>]
                  [--mqtt <broker-url> [--mqtt-room <name>]]
                  [--discover] [--replicate [--replication-factor <n>]]
                  (--webrtc and --janus need: npm install -g node-datachannel; --mqtt needs: npm install mqtt)
  perqz-mesh put <file> --peer <url>... [--encrypt] [--replication 2]
  perqz-mesh get <root> --peer <url>... [--key <key>] [-o <out>]
  perqz-mesh run <module.wasm> <input-file> --peer <url>... [--nodes 3] [--quorum 2] [-o <out>]
  perqz-mesh peers --peer <url>...

Common: --identity <path> (default ${defaultIdentityPath()})
`;

type Args = { _: string[]; flags: Map<string, string[]> };
function parse(argv: string[]): Args {
  const out: Args = { _: [], flags: new Map() };
  const bool = new Set(["open", "compute", "encrypt", "help", "webrtc", "discover", "replicate"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--") || a === "-o") {
      const name = a === "-o" ? "out" : a.slice(2);
      const value = bool.has(name) ? "true" : argv[++i];
      if (value === undefined) throw new Error(`missing value for ${a}`);
      out.flags.set(name, [...(out.flags.get(name) ?? []), value]);
    } else out._.push(a);
  }
  return out;
}
const one = (a: Args, k: string) => a.flags.get(k)?.at(-1);
const all = (a: Args, k: string) => a.flags.get(k) ?? [];
const num = (a: Args, k: string, d: number) => {
  const v = one(a, k);
  if (v === undefined) return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${k} must be a number`);
  return n;
};

async function main() {
  const args = parse(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || one(args, "help")) return void process.stdout.write(HELP);
  const { identity, created } = await loadOrCreateIdentity(one(args, "identity"));
  const client = () => {
    const peers = all(args, "peer");
    if (!peers.length) throw new Error("give at least one --peer <url>");
    return new MeshClient({ peers, identity, replication: num(args, "replication", 2) });
  };

  switch (cmd) {
    case "id":
      console.log(JSON.stringify({ publicKey: identity.publicKey, nodeId: nodeIdOf(identity.publicKey), created }, null, 2));
      return;
    case "node": {
      const publishers = one(args, "open") ? ("any" as const) : all(args, "publisher");
      const maxMb = one(args, "max-storage-mb");
      const janusUrl = one(args, "janus");
      let RTCPeerConnection: PeerConnectionCtor | undefined;
      if (one(args, "webrtc") || janusUrl) {
        try {
          RTCPeerConnection = ((await import("node-datachannel/polyfill" as string)) as { RTCPeerConnection: PeerConnectionCtor }).RTCPeerConnection;
        } catch {
          throw new Error("--webrtc and --janus need a WebRTC implementation: npm install node-datachannel");
        }
      }
      const mqttUrl = one(args, "mqtt");
      let mqtt: { client: MqttClientLike; room: string } | undefined;
      if (mqttUrl) {
        const room = one(args, "mqtt-room") ?? "default";
        const nodeId = nodeIdOf(identity.publicKey);
        const client = await connectMqtt(mqttUrl, {
          will: { topic: mqttPresenceTopic(room, nodeId), payload: new Uint8Array(0), retain: true },
        });
        mqtt = { client, room };
      }
      const node = new MeshNode({
        dataDir: one(args, "data") ?? "./mesh-data",
        identity,
        port: num(args, "port", 4737),
        host: one(args, "host") ?? "127.0.0.1",
        publishers,
        compute: !!one(args, "compute"),
        peers: all(args, "peer"),
        publicUrl: one(args, "public-url"),
        maxStorageBytes: maxMb === undefined ? undefined : Number(maxMb) * 1024 * 1024,
        tcpPort: one(args, "tcp-port") === undefined ? undefined : num(args, "tcp-port", 0),
        webrtc: one(args, "webrtc") && RTCPeerConnection ? { RTCPeerConnection } : undefined,
        janus: janusUrl && RTCPeerConnection ? { url: janusUrl, room: num(args, "janus-room", 1234), RTCPeerConnection } : undefined,
        mqtt,
        discovery: one(args, "discover") ? true : undefined,
        replication: one(args, "replicate") ? { factor: num(args, "replication-factor", 3) } : undefined,
      });
      const url = await node.start();
      console.log(`perqz-mesh node ${node.nodeId} listening on ${url} (WebSocket ${url.replace("http", "ws")}/v1/ws)`);
      if (node.tcpAddress) console.log(`frames over TCP: ${node.tcpAddress}`);
      if (janusUrl) console.log(`joined Janus room ${num(args, "janus-room", 1234)} at ${janusUrl} as ${node.nodeId}`);
      if (mqttUrl) console.log(`joined MQTT room "${mqtt!.room}" at ${mqttUrl} as ${node.nodeId}`);
      if (one(args, "discover")) console.log("gossip discovery on");
      if (one(args, "replicate")) console.log(`re-replication on (factor ${num(args, "replication-factor", 3)})`);
      console.log(`public key: ${identity.publicKey}`);
      if (publishers === "any") console.warn("warning: --open lets anyone store data here; use it only on a private network");
      const stop = () => node.stop().then(() => process.exit(0));
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      return;
    }
    case "put": {
      const file = args._[1];
      if (!file) throw new Error("usage: perqz-mesh put <file> --peer <url>");
      const data = new Uint8Array(await readFile(file));
      const key = one(args, "encrypt") ? randomKey() : undefined;
      const added = await client().addFile(data, { key, name: key ? undefined : basename(file) });
      console.log(JSON.stringify({ root: added.root, blocks: added.blocks.length, size: data.length, key: key && b64url(key) }, null, 2));
      if (key) console.error("keep the key safe: without it nobody, including the nodes, can read this file");
      return;
    }
    case "get": {
      const root = args._[1];
      if (!root) throw new Error("usage: perqz-mesh get <root> --peer <url>");
      const k = one(args, "key");
      const data = await client().readFile(root, { key: k ? fromB64url(k) : undefined });
      const out = one(args, "out");
      if (out) await writeFile(out, data);
      else process.stdout.write(data);
      return;
    }
    case "run": {
      const [, modulePath, inputPath] = args._;
      if (!modulePath || !inputPath) throw new Error("usage: perqz-mesh run <module.wasm> <input> --peer <url>");
      const c = client();
      const module = (await c.putBlock(new Uint8Array(await readFile(modulePath)))).cid;
      const input = (await c.putBlock(new Uint8Array(await readFile(inputPath)))).cid;
      const spec: JobSpec = { v: 1, abi: "pm-wasm-1", module, input };
      const r = await c.runJob(spec, { nodes: num(args, "nodes", 3), quorum: one(args, "quorum") ? num(args, "quorum", 2) : undefined });
      const output = await c.getBlock(r.output);
      const out = one(args, "out");
      if (out && output) await writeFile(out, output);
      console.log(JSON.stringify({ output: r.output, agreedBy: r.signers.length, of: r.results.length }, null, 2));
      return;
    }
    case "peers":
      console.log((await client().discover()).join("\n"));
      return;
    default:
      throw new Error(`unknown command ${cmd}\n\n${HELP}`);
  }
}

main().catch((e) => {
  console.error(`perqz-mesh: ${(e as Error).message}`);
  process.exit(1);
});
