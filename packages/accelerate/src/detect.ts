import { execFile } from "node:child_process";
import type { AcceleratorCapability } from "./capability.js";

export type ExecFileFn = (
  file: string,
  args: string[],
  opts: { timeout: number },
) => Promise<{ stdout: string; stderr: string }>;

function defaultExecFile(file: string, args: string[], opts: { timeout: number }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, opts, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
  });
}

/**
 * Parses `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits` output
 * and groups identical GPUs into `AcceleratorCapability` entries.
 */
export function parseNvidiaSmiCsv(csv: string): AcceleratorCapability[] {
  const grouped = new Map<string, { model: string; memoryMb: number; count: number }>();
  for (const rawLine of csv.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const comma = line.lastIndexOf(",");
    if (comma <= 0) continue;
    const model = line.slice(0, comma).trim();
    const mem = Number.parseInt(line.slice(comma + 1).trim(), 10);
    if (!model || !Number.isSafeInteger(mem) || mem < 1) continue;
    const key = `${model}\0${mem}`;
    const existing = grouped.get(key);
    if (existing) existing.count += 1;
    else grouped.set(key, { model, memoryMb: mem, count: 1 });
  }
  return [...grouped.values()].map((g) => ({
    v: 1 as const,
    kind: "gpu" as const,
    vendor: "nvidia",
    model: g.model,
    count: g.count,
    memoryMb: g.memoryMb,
  }));
}

/**
 * Probes local hardware accelerators (currently NVIDIA GPUs via `nvidia-smi`).
 * Returns `[]` cleanly when no supported accelerator CLI is available.
 */
export async function detectAccelerators(execFn: ExecFileFn = defaultExecFile): Promise<AcceleratorCapability[]> {
  try {
    const { stdout } = await execFn(
      "nvidia-smi",
      ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
      { timeout: 3000 },
    );
    return parseNvidiaSmiCsv(stdout);
  } catch {
    return [];
  }
}
