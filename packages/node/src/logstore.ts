import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson, isCid, MeshError } from "@perqz/mesh-core";
import { type LogEntry, type LogGenesis, logIdOf, LogReplica, validateGenesis } from "@perqz/mesh-db";

/** Replica logs on disk: `dir/<logId>/genesis.json` and an append-only `entries.jsonl`. */
export class FsLogStore {
  private open = new Map<string, LogReplica>();
  constructor(public readonly dir: string) {}

  async register(genesis: LogGenesis): Promise<string> {
    validateGenesis(genesis);
    const id = logIdOf(genesis);
    if (await this.get(id)) return id;
    await mkdir(join(this.dir, id), { recursive: true });
    await writeFile(join(this.dir, id, "genesis.json"), canonicalJson(genesis));
    this.open.set(id, new LogReplica(genesis));
    return id;
  }

  async get(id: string): Promise<LogReplica | null> {
    if (!isCid(id)) return null;
    const hit = this.open.get(id);
    if (hit) return hit;
    let genesis: LogGenesis;
    try {
      genesis = JSON.parse(await readFile(join(this.dir, id, "genesis.json"), "utf8"));
    } catch {
      return null;
    }
    const replica = new LogReplica(genesis);
    let lines: string[] = [];
    try {
      lines = (await readFile(join(this.dir, id, "entries.jsonl"), "utf8")).split("\n").filter(Boolean);
    } catch {
      /* no entries yet */
    }
    replica.append(lines.map((l) => JSON.parse(l) as LogEntry));
    this.open.set(id, replica);
    return replica;
  }

  async append(id: string, entries: LogEntry[]): Promise<number> {
    const replica = await this.get(id);
    if (!replica) throw new MeshError("unknown_log", id);
    const before = replica.entries.length;
    replica.append(entries);
    const added = replica.entries.slice(before);
    if (added.length) await appendFile(join(this.dir, id, "entries.jsonl"), added.map((e) => canonicalJson(e) + "\n").join(""));
    return added.length;
  }

  async list(): Promise<string[]> {
    try {
      return (await readdir(this.dir)).filter(isCid);
    } catch {
      return [];
    }
  }
}
