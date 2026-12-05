import {
  chunkBytes,
  cidOf,
  concatBytes,
  decodeManifest,
  DEFAULT_CHUNK_SIZE,
  encodeManifest,
  type FileManifest,
  MeshError,
  open,
  seal,
} from "@perqz/mesh-core";
import type { BlockSink, BlockSource } from "./store.js";

export interface AddFileOptions {
  chunkSize?: number;
  /** 32-byte key. Chunks are sealed before they leave this machine; nodes store only ciphertext. */
  key?: Uint8Array;
  name?: string;
  mime?: string;
}

export interface AddedFile {
  root: string;
  manifest: FileManifest;
  /** Every block of the file, root first. */
  blocks: string[];
}

/** Splits a file into chunks, writes them and a manifest, and returns the manifest's ID (the file's address). */
export async function addFile(sink: BlockSink, data: Uint8Array, opts: AddFileOptions = {}): Promise<AddedFile> {
  const chunkSize = opts.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const chunks: string[] = [];
  for (const chunk of chunkBytes(data, chunkSize)) {
    chunks.push(await sink.put(opts.key ? seal(opts.key, chunk) : chunk));
  }
  const manifest: FileManifest = opts.key
    ? { v: 1, type: "file", size: data.length, chunkSize, chunks, encrypted: true }
    : { v: 1, type: "file", size: data.length, chunkSize, chunks, name: opts.name, mime: opts.mime };
  const root = await sink.put(encodeManifest(manifest));
  return { root, manifest, blocks: [root, ...chunks] };
}

export async function getVerified(source: BlockSource, cid: string): Promise<Uint8Array> {
  const data = await source.get(cid);
  if (!data) throw new MeshError("not_found", cid);
  if (cidOf(data) !== cid) throw new MeshError("bad_hash", cid);
  return data;
}

export async function readManifest(source: BlockSource, root: string): Promise<FileManifest> {
  return decodeManifest(await getVerified(source, root));
}

/** Reads a file back, checking every block's hash, and opening sealed chunks with `key`. */
export async function readFile(source: BlockSource, root: string, opts: { key?: Uint8Array } = {}): Promise<Uint8Array> {
  const manifest = await readManifest(source, root);
  if (manifest.encrypted && !opts.key) throw new MeshError("key_required", "this file is encrypted");
  const parts: Uint8Array[] = [];
  for (const cid of manifest.chunks) {
    const block = await getVerified(source, cid);
    parts.push(manifest.encrypted && opts.key ? open(opts.key, block) : block);
  }
  const out = concatBytes(parts);
  if (out.length !== manifest.size) throw new MeshError("bad_size", `expected ${manifest.size}, got ${out.length}`);
  return out;
}

/** All block IDs of a stored file, root first (what a node must hold to serve it). */
export async function fileBlocks(source: BlockSource, root: string): Promise<string[]> {
  return [root, ...(await readManifest(source, root)).chunks];
}
