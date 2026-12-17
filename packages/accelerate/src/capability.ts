import {
  canonicalBytes,
  cidOf,
  type Identity,
  MeshError,
  type Signed,
  signObject,
  verifyObject,
} from "@perqz/mesh-core";

export const ACCELERATOR_KINDS = ["gpu", "npu", "tpu", "fpga", "other"] as const;
export type AcceleratorKind = (typeof ACCELERATOR_KINDS)[number];

export type AcceleratorCapabilityValue = string | number | boolean;
export type AcceleratorCapabilitiesMap = Record<string, AcceleratorCapabilityValue>;

/**
 * Hardware accelerator inventory offered by a mesh node.
 * `memoryMb` is the VRAM / accelerator RAM in MiB per device; `count` is the number of matching devices.
 */
export interface AcceleratorCapability {
  v: 1;
  kind: AcceleratorKind;
  vendor: string;
  model: string;
  count: number;
  memoryMb: number;
  capabilities?: AcceleratorCapabilitiesMap;
}

export type SignedAcceleratorCapability = Signed<AcceleratorCapability>;

export interface AcceleratorRequirement {
  kind: AcceleratorKind;
  minMemoryMb?: number;
  minCount?: number;
  vendor?: string;
  model?: string;
  capabilities?: AcceleratorCapabilitiesMap;
}

export function isAcceleratorKind(value: unknown): value is AcceleratorKind {
  return typeof value === "string" && (ACCELERATOR_KINDS as readonly string[]).includes(value);
}

export function acceleratorIdOf(cap: AcceleratorCapability): string {
  return cidOf(canonicalBytes(cap));
}

function validateCapabilitiesMap(map: unknown): asserts map is AcceleratorCapabilitiesMap {
  if (typeof map !== "object" || map === null || Array.isArray(map)) {
    throw new MeshError("bad_accelerator", "capabilities must be a plain object");
  }
  for (const [k, v] of Object.entries(map)) {
    if (typeof k !== "string" || !k.length) {
      throw new MeshError("bad_accelerator", "capability key must be a non-empty string");
    }
    if (typeof v === "number") {
      if (!Number.isSafeInteger(v)) {
        throw new MeshError("bad_accelerator", `capability '${k}' number must be a safe integer`);
      }
    } else if (typeof v !== "string" && typeof v !== "boolean") {
      throw new MeshError("bad_accelerator", `capability '${k}' must be string, boolean, or safe integer`);
    }
  }
}

export function validateAcceleratorCapability(cap: unknown): asserts cap is AcceleratorCapability {
  const c = cap as Partial<AcceleratorCapability>;
  if (typeof c !== "object" || c === null || c.v !== 1) {
    throw new MeshError("bad_accelerator", "expected { v: 1, kind, vendor, model, count, memoryMb }");
  }
  if (!isAcceleratorKind(c.kind)) {
    throw new MeshError("bad_accelerator", `invalid accelerator kind: ${String(c.kind)}`);
  }
  if (typeof c.vendor !== "string" || !c.vendor.trim()) {
    throw new MeshError("bad_accelerator", "vendor must be a non-empty string");
  }
  if (typeof c.model !== "string" || !c.model.trim()) {
    throw new MeshError("bad_accelerator", "model must be a non-empty string");
  }
  if (typeof c.count !== "number" || !Number.isSafeInteger(c.count) || c.count < 1) {
    throw new MeshError("bad_accelerator", "count must be a positive integer");
  }
  if (typeof c.memoryMb !== "number" || !Number.isSafeInteger(c.memoryMb) || c.memoryMb < 1) {
    throw new MeshError("bad_accelerator", "memoryMb must be a positive integer");
  }
  if (c.capabilities !== undefined) {
    validateCapabilitiesMap(c.capabilities);
  }
}

export function signAcceleratorCapability(
  identity: Identity,
  cap: AcceleratorCapability,
): SignedAcceleratorCapability {
  validateAcceleratorCapability(cap);
  return signObject(identity, cap);
}

export function verifyAcceleratorCapability(cap: unknown): cap is SignedAcceleratorCapability {
  try {
    validateAcceleratorCapability(cap);
  } catch {
    return false;
  }
  return verifyObject(cap);
}

export function matchesAccelerator(cap: AcceleratorCapability, req: AcceleratorRequirement): boolean {
  if (cap.kind !== req.kind) return false;
  if (req.minMemoryMb !== undefined && cap.memoryMb < req.minMemoryMb) return false;
  if (req.minCount !== undefined && cap.count < req.minCount) return false;
  if (req.vendor !== undefined && cap.vendor.toLowerCase() !== req.vendor.toLowerCase()) return false;
  if (req.model !== undefined && !cap.model.toLowerCase().includes(req.model.toLowerCase())) return false;
  if (req.capabilities) {
    const offered = cap.capabilities ?? {};
    for (const [k, expected] of Object.entries(req.capabilities)) {
      const actual = offered[k];
      if (actual === undefined) return false;
      if (typeof expected === "number") {
        if (typeof actual !== "number" || actual < expected) return false;
      } else if (actual !== expected) {
        return false;
      }
    }
  }
  return true;
}

export function matchNodeAccelerators<T extends AcceleratorCapability>(
  caps: readonly T[],
  req: AcceleratorRequirement,
): T[] {
  return caps
    .filter((cap) => matchesAccelerator(cap, req))
    .sort((a, b) => b.memoryMb * b.count - a.memoryMb * a.count);
}
