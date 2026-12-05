import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertCid, cidOf, MAX_CHUNK_SIZE, MeshError } from "@perqz/mesh-core";

/** Biggest block a store accepts: one chunk plus sealing overhead and room for a manifest. */
export const MAX_BLOCK_SIZE = MAX_CHUNK_SIZE + 64 * 1024;

/** Anything blocks can be read from (a local store, a remote client). Must return verified bytes or null. */
export interface BlockSource {
  get(cid: string): Promise<Uint8Array | null>;
}
/** Anything blocks can be written to. Returns the block's content ID. */
export interface BlockSink {
  put(data: Uint8Array): Promise<string>;
}

export interface BlockStore extends BlockSource, BlockSink {
  has(cid: string): Promise<boolean>;
  delete(cid: string): Promise<void>;
  list(): Promise<string[]>;
  /** Total stored bytes. */
  size(): Promise<number>;
}

function checkSize(data: Uint8Array) {
  if (data.length > MAX_BLOCK_SIZE) throw new MeshError("block_too_large", `${data.length} > ${MAX_BLOCK_SIZE}`);
}

export class MemoryBlockStore implements BlockStore {
  private blocks = new Map<string, Uint8Array>();
  async has(cid: string) {
    return this.blocks.has(cid);
  }
  async get(cid: string) {
    const b = this.blocks.get(cid);
    return b ? b.slice() : null;
  }
  async put(data: Uint8Array) {
    checkSize(data);
    const cid = cidOf(data);
    if (!this.blocks.has(cid)) this.blocks.set(cid, data.slice());
    return cid;
  }
  async delete(cid: string) {
    this.blocks.delete(cid);
  }
  async list() {
    return [...this.blocks.keys()];
  }
  async size() {
    let n = 0;
    for (const b of this.blocks.values()) n += b.length;
    return n;
  }
}

/**
 * Blocks as files under `dir/<2 chars>/<cid>`. Writes go to a temp file and are renamed, so a crash never
 * leaves a half-written block. Reads re-hash the bytes; a block whose hash no longer matches is reported.
 */
export class FsBlockStore implements BlockStore {
  constructor(public readonly dir: string) {}

  private pathOf(cid: string) {
    assertCid(cid);
    return join(this.dir, cid.slice(3, 5), cid);
  }

  async has(cid: string) {
    try {
      await stat(this.pathOf(cid));
      return true;
    } catch {
      return false;
    }
  }

  async get(cid: string) {
    let data: Uint8Array;
    try {
      data = new Uint8Array(await readFile(this.pathOf(cid)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    if (cidOf(data) !== cid) throw new MeshError("corrupt_block", cid);
    return data;
  }

  async put(data: Uint8Array) {
    checkSize(data);
    const cid = cidOf(data);
    const path = this.pathOf(cid);
    if (await this.has(cid)) return cid;
    await mkdir(join(this.dir, cid.slice(3, 5)), { recursive: true });
    const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, path);
    return cid;
  }

  async delete(cid: string) {
    await rm(this.pathOf(cid), { force: true });
  }

  async list() {
    const out: string[] = [];
    let shards: string[];
    try {
      shards = await readdir(this.dir);
    } catch {
      return out;
    }
    for (const shard of shards) {
      if (shard.length !== 2) continue;
      for (const name of await readdir(join(this.dir, shard))) if (!name.endsWith(".tmp")) out.push(name);
    }
    return out;
  }

  async size() {
    let n = 0;
    for (const cid of await this.list()) n += (await stat(this.pathOf(cid))).size;
    return n;
  }
}
