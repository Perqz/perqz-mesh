import { MeshError } from "@perqz/mesh-core";
import { ChannelEvents, fragmenting, type MessageChannel } from "./channel.js";

/** Label of the data channel that carries mesh frames. */
export const DATA_CHANNEL_LABEL = "perqz-mesh.v1";
/** Data-channel messages are kept at or below this size (frames are split; see `fragmenting`). */
export const DATA_CHANNEL_MESSAGE_SIZE = 16 * 1024;

/** The parts of the W3C RTCDataChannel API used here (browsers, node-datachannel, wrtc, Deno). */
export interface DataChannelLike {
  label?: string;
  binaryType: string;
  readyState: string;
  send(data: ArrayBufferView | ArrayBuffer | string): void;
  close(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onopen: (() => void) | null;
}

/** The parts of RTCPeerConnection used here. Pass the browser's, or one from node-datachannel/polyfill or wrtc. */
export interface PeerConnectionLike {
  createDataChannel(label: string, init?: { ordered?: boolean }): DataChannelLike;
  createOffer(): Promise<{ type: string; sdp?: string }>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(d: { type: string; sdp?: string }): Promise<void>;
  setRemoteDescription(d: { type: string; sdp?: string }): Promise<void>;
  readonly localDescription: { type: string; sdp: string } | null;
  iceGatheringState: string;
  onicegatheringstatechange: (() => void) | null;
  ondatachannel: ((e: { channel: DataChannelLike }) => void) | null;
  close(): void;
}
export type PeerConnectionCtor = new (config?: { iceServers?: { urls: string | string[] }[] }) => PeerConnectionLike;

export function openDataChannel(dc: DataChannelLike, timeoutMs = 15_000): Promise<DataChannelLike> {
  if (dc.readyState === "open") return Promise.resolve(dc);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new MeshError("timeout", "data channel did not open")), timeoutMs);
    dc.onopen = () => {
      clearTimeout(t);
      resolve(dc);
    };
  });
}

/** Mesh frames over a WebRTC data channel (split into pieces of at most `maxMessageSize`). */
export function fromDataChannel(dc: DataChannelLike, maxMessageSize = DATA_CHANNEL_MESSAGE_SIZE): MessageChannel {
  const ev = new ChannelEvents();
  dc.binaryType = "arraybuffer";
  dc.onmessage = (e) => {
    const d = e.data;
    if (d instanceof ArrayBuffer) ev.emitMessage(new Uint8Array(d));
    else if (ArrayBuffer.isView(d)) ev.emitMessage(new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice());
  };
  dc.onclose = () => ev.emitClose();
  const raw: MessageChannel = {
    send: (d) => dc.send(d),
    close: () => dc.close(),
    onMessage: (cb) => ev.onMessage(cb),
    onClose: (cb) => ev.onClose(cb),
  };
  return fragmenting(raw, maxMessageSize);
}

function gathered(pc: PeerConnectionLike, timeoutMs = 10_000): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, timeoutMs);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(t);
        resolve();
      }
    };
  });
}

/** Caller side: creates the mesh data channel and an offer with all ICE candidates included (no trickle). */
export async function createWebRtcOffer(pc: PeerConnectionLike): Promise<{ offer: string; channel: Promise<MessageChannel> }> {
  const dc = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
  await pc.setLocalDescription(await pc.createOffer());
  await gathered(pc);
  return { offer: pc.localDescription!.sdp, channel: openDataChannel(dc).then((d) => fromDataChannel(d)) };
}

export async function completeWebRtcOffer(pc: PeerConnectionLike, answer: string): Promise<void> {
  await pc.setRemoteDescription({ type: "answer", sdp: answer });
}

/** Answering side (for example a mesh node): returns the answer and the channel once the caller opens it. */
export async function answerWebRtcOffer(pc: PeerConnectionLike, offer: string): Promise<{ answer: string; channel: Promise<MessageChannel> }> {
  const channel = new Promise<MessageChannel>((resolve) => {
    pc.ondatachannel = (e) => {
      if (e.channel.label && e.channel.label !== DATA_CHANNEL_LABEL) return;
      void openDataChannel(e.channel).then((d) => resolve(fromDataChannel(d)));
    };
  });
  await pc.setRemoteDescription({ type: "offer", sdp: offer });
  await pc.setLocalDescription(await pc.createAnswer());
  await gathered(pc);
  return { answer: pc.localDescription!.sdp, channel };
}
