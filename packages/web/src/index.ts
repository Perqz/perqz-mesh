/**
 * Perqz Mesh for the browser. Pure Web platform: Web Crypto, fetch and WebSocket, no Node, no dependencies.
 * Every signing/hashing/sealing call is async, but the bytes match the Node core and every other language,
 * so a browser and a server agree on content IDs, signatures and sealed data.
 */
export * from "./errors.js";
export * from "./bytes.js";
export * from "./crypto.js";
export * from "./files.js";
export * from "./log.js";
export * from "./client.js";
export * from "./ws.js";
export { Frame, METHODS } from "./messages.js";
export { encodeMessage, decodeMessage } from "./protobuf.js";

export const PROTOCOL_VERSION = 1;
export const VERSION = "0.1.0";
