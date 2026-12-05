import { MeshError } from "@perqz/mesh-core";

/** Reads the memory limits a module declares (pm-wasm-1 modules must define their own memory). */
export function declaredMemory(module: Uint8Array): { min: number; max?: number } | null {
  if (module.length < 8 || module[0] !== 0 || module[1] !== 0x61 || module[2] !== 0x73 || module[3] !== 0x6d) {
    throw new MeshError("bad_module", "not a WebAssembly module");
  }
  let at = 8;
  const u32 = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = module[at++];
      if (b === undefined) throw new MeshError("bad_module", "truncated");
      result |= (b & 0x7f) << shift;
      if (!(b & 0x80)) return result >>> 0;
      shift += 7;
      if (shift > 35) throw new MeshError("bad_module", "bad LEB128");
    }
  };
  while (at < module.length) {
    const id = module[at++];
    const size = u32();
    const end = at + size;
    if (id === 5) {
      if (u32() < 1) return null;
      const flags = u32();
      const min = u32();
      return flags & 1 ? { min, max: u32() } : { min };
    }
    at = end;
  }
  return null;
}

// ---- tiny module builder, used by the examples and tests (no toolchain needed) ----

const leb = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
};
const section = (id: number, content: number[]) => [id, ...leb(content.length), ...content];
const vec = (items: number[][]) => [...leb(items.length), ...items.flat()];
const name = (s: string) => {
  const b = [...Buffer.from(s, "utf8")];
  return [...leb(b.length), ...b];
};

/**
 * Builds a pm-wasm-1 module with one exported `run(inputLength: i32) -> outputLength: i32` whose body is the
 * given raw instructions (the final `end` is added).
 */
export function buildRunModule(
  body: number[],
  opts: { i32Locals?: number; minPages?: number; maxPages?: number | null; importHostFunction?: boolean } = {},
): Uint8Array {
  const { i32Locals = 0, minPages = 1, maxPages = 16, importHostFunction = false } = opts;
  const types = section(1, vec([[0x60, 1, 0x7f, 1, 0x7f]]));
  const imports = importHostFunction ? section(2, vec([[...name("env"), ...name("host"), 0x00, 0]])) : [];
  const funcs = section(3, vec([[0]]));
  const memory = section(5, vec([maxPages === null ? [0, ...leb(minPages)] : [1, ...leb(minPages), ...leb(maxPages)]]));
  const runIndex = importHostFunction ? 1 : 0;
  const exports = section(7, vec([[...name("memory"), 2, 0], [...name("run"), 0, runIndex]]));
  const fn = [...(i32Locals ? [1, ...leb(i32Locals), 0x7f] : [0]), ...body, 0x0b];
  const code = section(10, vec([[...leb(fn.length), ...fn]]));
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...types, ...imports, ...funcs, ...memory, ...exports, ...code]);
}

/** Example job: upper-cases ASCII letters of the input in place. */
export function uppercaseModule(): Uint8Array {
  // params: 0 = len; locals: 1 = i, 2 = c
  return buildRunModule(
    [
      0x02, 0x40, 0x03, 0x40, // block, loop
      0x20, 1, 0x20, 0, 0x4f, 0x0d, 1, // if i >= len break
      0x20, 1, 0x2d, 0, 0, 0x21, 2, // c = mem[i]
      0x20, 2, 0x41, 0xe1, 0, 0x4f, 0x20, 2, 0x41, 0xfa, 0, 0x4d, 0x71, // c >= 'a' && c <= 'z'
      0x04, 0x40, 0x20, 1, 0x20, 2, 0x41, 0x20, 0x6b, 0x3a, 0, 0, 0x0b, // mem[i] = c - 32
      0x20, 1, 0x41, 1, 0x6a, 0x21, 1, 0x0c, 0, // i++, continue
      0x0b, 0x0b, // end loop, end block
      0x20, 0, // return len
    ],
    { i32Locals: 2 },
  );
}

/** Example job that never finishes (to show time limits). */
export function spinModule(): Uint8Array {
  return buildRunModule([0x03, 0x40, 0x0c, 0, 0x0b, 0x41, 0]);
}
