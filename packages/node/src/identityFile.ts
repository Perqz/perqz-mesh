import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { generateIdentity, type Identity, isPublicKey } from "@perqz/mesh-core";

export const defaultIdentityPath = () => join(homedir(), ".perqz-mesh", "identity.json");

/** Loads an identity file, creating one (readable only by you) when missing. */
export async function loadOrCreateIdentity(path = defaultIdentityPath()): Promise<{ identity: Identity; created: boolean }> {
  try {
    const id = JSON.parse(await readFile(path, "utf8")) as Identity;
    if (!isPublicKey(id.publicKey) || typeof id.privateKey !== "string") throw new Error(`invalid identity file ${path}`);
    return { identity: id, created: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const identity = generateIdentity();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ v: 1, ...identity }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await chmod(path, 0o600).catch(() => undefined);
  return { identity, created: true };
}
