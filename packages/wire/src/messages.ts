import type { Schema } from "./protobuf.js";

// Mirrors proto/perqz/mesh/v1/mesh.proto. Field names are camelCase here; numbers and types match.
export const Auth: Schema = [
  { no: 1, name: "key", type: "string" },
  { no: 2, name: "ts", type: "int64" },
  { no: 3, name: "sig", type: "string" },
];
export const ErrorMsg: Schema = [
  { no: 1, name: "code", type: "string" },
  { no: 2, name: "message", type: "string" },
];
export const Frame: Schema = [
  { no: 1, name: "id", type: "uint64" },
  { no: 2, name: "method", type: "string" },
  { no: 3, name: "payload", type: "bytes" },
  { no: 4, name: "auth", type: "message", message: Auth },
  { no: 5, name: "error", type: "message", message: ErrorMsg },
  { no: 6, name: "response", type: "bool" },
];

const empty: Schema = [];
const s = (name: string, type: "string" | "bytes" | "uint64" | "bool" | "uint32", no: number, repeated = false) => ({
  no,
  name,
  type,
  repeated,
});

export interface MethodDef {
  request: Schema;
  response: Schema;
  /** Writes need an Auth signature from an allowed publisher. */
  write: boolean;
}

export const METHODS: Record<string, MethodDef> = {
  Info: {
    request: empty,
    response: [
      s("protocol", "uint32", 1),
      s("version", "string", 2),
      s("nodeId", "string", 3),
      s("publicKey", "string", 4),
      s("storage", "bool", 5),
      s("logs", "bool", 6),
      s("compute", "bool", 7),
      s("open", "bool", 8),
      s("acceleratorsJson", "bytes", 9, true),
    ],
    write: false,
  },
  Peers: { request: empty, response: [s("peers", "string", 1, true)], write: false },
  GetBlock: { request: [s("cid", "string", 1)], response: [s("data", "bytes", 1)], write: false },
  PutBlock: { request: [s("data", "bytes", 1), s("expectedCid", "string", 2)], response: [s("cid", "string", 1)], write: true },
  Challenge: { request: [s("cid", "string", 1), s("nonce", "string", 2)], response: [s("answer", "string", 1)], write: false },
  RunJob: { request: [s("specJson", "bytes", 1)], response: [s("resultJson", "bytes", 1)], write: true },
  RegisterLog: { request: [s("genesisJson", "bytes", 1)], response: [s("log", "string", 1)], write: true },
  GetLog: {
    request: [s("log", "string", 1)],
    response: [s("genesisJson", "bytes", 1), s("length", "uint64", 2), s("headJson", "bytes", 3)],
    write: false,
  },
  GetEntries: { request: [s("log", "string", 1), s("since", "uint64", 2)], response: [s("entriesJson", "bytes", 1, true)], write: false },
  AppendEntries: {
    request: [s("log", "string", 1), s("entriesJson", "bytes", 2, true)],
    response: [s("added", "uint64", 1), s("length", "uint64", 2)],
    write: false,
  },
  // Live log tail: one request, many responses. The first reply carries entries since `since` (catch-up),
  // then the node pushes a reply (same frame id) whenever the log grows. Needs a bidirectional transport
  // (WebSocket/TCP/WebRTC/Janus/MQTT), not plain HTTP request/response.
  Subscribe: { request: [s("log", "string", 1), s("since", "uint64", 2)], response: [s("entriesJson", "bytes", 1, true)], write: false },
};
