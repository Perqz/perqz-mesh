import { canonicalBytes, fromUtf8 } from "./bytes.js";
import { isCid } from "./cid.js";
import { MeshError } from "./errors.js";

export const DEFAULT_CHUNK_SIZE = 256 * 1024;
export const MAX_CHUNK_SIZE = 1024 * 1024;

/** The root block of a stored file: an ordered list of chunk IDs. */
export interface FileManifest {
  v: 1;
  type: "file";
  size: number;
  chunkSize: number;
  chunks: string[];
  /** Chunks are sealed with a key the nodes never see; name and type are then left out. */
  encrypted?: true;
  name?: string;
  mime?: string;
}

export function chunkBytes(data: Uint8Array, chunkSize = DEFAULT_CHUNK_SIZE): Uint8Array[] {
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_CHUNK_SIZE) {
    throw new MeshError("bad_chunk_size", `chunk size must be 1..${MAX_CHUNK_SIZE}`);
  }
  const out: Uint8Array[] = [];
  for (let at = 0; at < data.length; at += chunkSize) out.push(data.subarray(at, at + chunkSize));
  return out;
}

export const encodeManifest = (m: FileManifest): Uint8Array => canonicalBytes(m);

export function decodeManifest(bytes: Uint8Array): FileManifest {
  let m: unknown;
  try {
    m = JSON.parse(fromUtf8(bytes));
  } catch {
    throw new MeshError("bad_manifest", "not JSON");
  }
  const f = m as Partial<FileManifest>;
  if (
    typeof f !== "object" ||
    f === null ||
    f.v !== 1 ||
    f.type !== "file" ||
    !Number.isSafeInteger(f.size) ||
    (f.size as number) < 0 ||
    !Number.isSafeInteger(f.chunkSize) ||
    !Array.isArray(f.chunks) ||
    !f.chunks.every(isCid)
  ) {
    throw new MeshError("bad_manifest", "not a Perqz Mesh file manifest");
  }
  return f as FileManifest;
}
