import { spawn, type ChildProcess } from "node:child_process";
import { MeshError } from "@perqz/mesh-core";
import type { AcceleratorCapability } from "./capability.js";
import type { AccelJobLimits, AccelJobSpec, AccelRunner } from "./jobs.js";

export type DockerSpawn = (
  command: string,
  args: string[],
  opts: { stdio: ["pipe", "pipe", "pipe"] },
) => ChildProcess;

export interface DockerAccelRunnerOptions {
  binary?: string;
  spawnFn?: DockerSpawn;
  tmpfsSizeMb?: number;
  /** Override GPU/accelerator device flags. Defaults to `["--gpus", "all"]` for NVIDIA GPUs. */
  deviceFlags?: (accelerator: AcceleratorCapability, spec: AccelJobSpec) => string[];
}

export function buildDockerArgs(
  spec: AccelJobSpec,
  limits: AccelJobLimits,
  accelerator: AcceleratorCapability,
  opts: Pick<DockerAccelRunnerOptions, "tmpfsSizeMb" | "deviceFlags"> = {},
): string[] {
  const tmpfsMb = opts.tmpfsSizeMb ?? 64;
  const gpuFlags = opts.deviceFlags
    ? opts.deviceFlags(accelerator, spec)
    : accelerator.kind === "gpu" && accelerator.vendor.toLowerCase() === "nvidia"
      ? ["--gpus", "all"]
      : [];

  return [
    "run",
    "--rm",
    "--init",
    "--network=none",
    "--read-only",
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,size=${tmpfsMb}m`,
    "--memory",
    `${limits.maxMemoryMb}m`,
    ...gpuFlags,
    "-i",
    spec.image,
    ...(spec.entrypoint ?? []),
  ];
}

/**
 * Runs a `pm-accel-1` job inside an isolated, network-disabled, read-only Docker container,
 * streaming `input` on stdin and reading `output` from stdout (zero disk writes).
 */
export class DockerAccelRunner implements AccelRunner {
  private readonly binary: string;
  private readonly spawnFn: DockerSpawn;
  private readonly tmpfsSizeMb?: number;
  private readonly deviceFlags?: (accelerator: AcceleratorCapability, spec: AccelJobSpec) => string[];

  constructor(opts: DockerAccelRunnerOptions = {}) {
    this.binary = opts.binary ?? "docker";
    this.spawnFn = opts.spawnFn ?? ((cmd, args, o) => spawn(cmd, args, o));
    this.tmpfsSizeMb = opts.tmpfsSizeMb;
    this.deviceFlags = opts.deviceFlags;
  }

  run(
    spec: AccelJobSpec,
    input: Uint8Array,
    limits: AccelJobLimits,
    accelerator: AcceleratorCapability,
  ): Promise<Uint8Array> {
    const args = buildDockerArgs(spec, limits, accelerator, {
      tmpfsSizeMb: this.tmpfsSizeMb,
      deviceFlags: this.deviceFlags,
    });

    return new Promise((resolve, reject) => {
      const child = this.spawnFn(this.binary, args, { stdio: ["pipe", "pipe", "pipe"] });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let outSize = 0;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already exited */
        }
        finish(() => reject(new MeshError("timeout", `accel job ran longer than ${limits.timeoutMs} ms`)));
      }, limits.timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        outSize += chunk.length;
        if (outSize > limits.maxOutputBytes) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* already exited */
          }
          finish(() => reject(new MeshError("output_too_large", `output exceeded ${limits.maxOutputBytes} bytes`)));
          return;
        }
        outChunks.push(chunk);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (errChunks.reduce((n, b) => n + b.length, 0) < 16384) errChunks.push(chunk);
      });

      child.on("error", (err) => {
        finish(() => reject(new MeshError("accel_runtime_unavailable", err.message)));
      });

      child.on("close", (code) => {
        if (code === 0) {
          finish(() => resolve(new Uint8Array(Buffer.concat(outChunks))));
        } else {
          const stderr = Buffer.concat(errChunks).toString("utf8").trim();
          finish(() =>
            reject(new MeshError("job_failed", stderr ? `container exited (${code}): ${stderr}` : `container exited (${code})`)),
          );
        }
      });

      child.stdin?.end(input);
    });
  }
}
