import { b64url, canonicalBytes, concatBytes, fromB64url, fromUtf8 } from "./bytes.js";
import { cidOf, isCid, open, seal, sha256 } from "./crypto.js";
import { MeshError } from "./errors.js";

export const DEFAULT_CHUNK_SIZE = 256 * 1024;
export const MAX_BLOCK = 1024 * 1024 + 64 * 1024;

export interface BlockSource {
  get(cid: string): Promise<Uint8Array | null>;
}
export interface BlockSink {
  put(data: Uint8Array): Promise<string>;
}

export interface FileManifest {
  v: 1;
  type: "file";
  size: number;
  chunkSize: number;
  chunks: string[];
  name?: string;
  mime?: string;
  encrypted?: true;
}

/** Holds blocks in memory; handy for tests and for buffering before upload. */
export class MemoryStore implements BlockSource, BlockSink {
  readonly blocks = new Map<string, Uint8Array>();
  async put(data: Uint8Array): Promise<string> {
    const cid = await cidOf(data);
    if (!this.blocks.has(cid)) this.blocks.set(cid, data.slice());
    return cid;
  }
  async get(cid: string): Promise<Uint8Array | null> {
    return this.blocks.get(cid) ?? null;
  }
}

export interface AddFileOptions {
  chunkSize?: number;
  key?: Uint8Array;
  name?: string;
  mime?: string;
}
export interface AddedFile {
  root: string;
  manifest: FileManifest;
  blocks: string[];
}

export async function addFile(sink: BlockSink, data: Uint8Array, opts: AddFileOptions = {}): Promise<AddedFile> {
  const chunkSize = opts.chunkSize ?? DEFAULT_CHUNK_SIZE;
  if (chunkSize < 1 || chunkSize > 1024 * 1024) throw new MeshError("bad_chunk_size", String(chunkSize));
  const chunks: string[] = [];
  for (let at = 0; at < data.length || (at === 0 && data.length === 0); at += chunkSize) {
    const part = data.subarray(at, Math.min(data.length, at + chunkSize));
    chunks.push(await sink.put(opts.key ? await seal(opts.key, part) : part));
    if (data.length === 0) break;
  }
  const manifest: FileManifest = opts.key
    ? { v: 1, type: "file", size: data.length, chunkSize, chunks, encrypted: true }
    : { v: 1, type: "file", size: data.length, chunkSize, chunks, name: opts.name, mime: opts.mime };
  const root = await sink.put(canonicalBytes(manifest));
  return { root, manifest, blocks: [root, ...chunks] };
}

function decodeManifest(bytes: Uint8Array): FileManifest {
  let m: FileManifest;
  try {
    m = JSON.parse(fromUtf8(bytes));
  } catch {
    throw new MeshError("bad_manifest", "not JSON");
  }
  if (m?.v !== 1 || m.type !== "file" || !Array.isArray(m.chunks) || !Number.isSafeInteger(m.size)) throw new MeshError("bad_manifest");
  return m;
}

export async function getVerified(source: BlockSource, cid: string): Promise<Uint8Array> {
  const data = await source.get(cid);
  if (!data) throw new MeshError("not_found", cid);
  if ((await cidOf(data)) !== cid) throw new MeshError("bad_hash", cid);
  return data;
}

export async function readManifest(source: BlockSource, root: string): Promise<FileManifest> {
  return decodeManifest(await getVerified(source, root));
}

export async function readFile(source: BlockSource, root: string, opts: { key?: Uint8Array } = {}): Promise<Uint8Array> {
  const manifest = await readManifest(source, root);
  if (manifest.encrypted && !opts.key) throw new MeshError("key_required", "this file is encrypted");
  const parts: Uint8Array[] = [];
  for (const cid of manifest.chunks) {
    if (!isCid(cid)) throw new MeshError("bad_manifest", "chunk id");
    const block = await getVerified(source, cid);
    parts.push(manifest.encrypted && opts.key ? await open(opts.key, block) : block);
  }
  const out = concatBytes(parts);
  if (out.length !== manifest.size) throw new MeshError("bad_size", `expected ${manifest.size}, got ${out.length}`);
  return out;
}

// --- storage proofs ---

export function newNonce(): string {
  const b = new Uint8Array(16);
  (globalThis as { crypto: Crypto }).crypto.getRandomValues(b);
  return b64url(b);
}

export async function answerChallenge(block: Uint8Array, nonce: string): Promise<string> {
  return b64url(await sha256(concatBytes([fromB64url(nonce), block])));
}

export function checkAnswer(expected: string, answer: unknown): boolean {
  return typeof answer === "string" && answer === expected;
}
