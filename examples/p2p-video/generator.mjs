// A parametric COLOR procedural-video generator as a pm-wasm-1 module (ADR-015 Layer 3).
//
// The module exports run(inputLength) -> outputLength: it reads 8 style/motion bytes from memory and
// writes w*h*3 RGB bytes for ONE frame. Same module + same input => same bytes on every node, so the
// mesh can split frames across peers and accept each by quorum. Integer-only (no floats/trig, no host
// imports) to satisfy the pm-wasm-1 sandbox. GPU is never involved.
//
// Input bytes: [0]=frame [1]=rSpeed [2]=gSpeed [3]=bSpeed [4]=rFreq [5]=gFreq [6]=bFreq [7]=reserved
//
// Pixel p -> (x = p%w, y = p/w):
//   r = (x*rFreq     + frame*rSpeed) & 255
//   g = (y*gFreq     + frame*gSpeed) & 255
//   b = ((x+y)*bFreq + frame*bSpeed) & 255
import { pathToFileURL } from "node:url";

const COMPUTE = new URL("../../packages/compute/dist/index.js", import.meta.url).href;

// ---- tiny wasm emit helpers -------------------------------------------------
const sleb = (n) => { const o = []; let more = true; while (more) { let b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && (b & 0x40))) more = false; else b |= 0x80; o.push(b); } return o; };
const uleb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const C = (n) => [0x41, ...sleb(n)];          // i32.const
const GET = (i) => [0x20, ...uleb(i)];        // local.get
const SET = (i) => [0x21, ...uleb(i)];        // local.set
const LOAD8 = (off) => [0x41, 0x00, 0x2d, 0x00, ...uleb(off)]; // i32.load8_u mem[off]
const ST8 = (off) => [0x3a, 0x00, ...uleb(off)];               // i32.store8 [addr,val] -> mem[addr+off]
const MUL = 0x6c, ADD = 0x6a, AND = 0x71, GE_U = 0x4f, REM_U = 0x6f, DIV_U = 0x6e;

// locals (all i32): 0=param inLen, 1=p 2=x 3=y 4=frame 5=rS 6=gS 7=bS 8=rF 9=gF 10=bF 11=base
const P = 1, X = 2, Y = 3, FR = 4, RS = 5, GS = 6, BS = 7, RF = 8, GF = 9, BF = 10, BASE = 11;

export async function buildVideoModule({ w = 128, h = 72 } = {}) {
  const { buildRunModule } = await import(COMPUTE);
  const N = w * h, OUT = N * 3;
  if (OUT > 65536) throw new Error(`frame ${w}x${h} exceeds one 64KiB page`);
  const body = [
    ...LOAD8(0), ...SET(FR), ...LOAD8(1), ...SET(RS), ...LOAD8(2), ...SET(GS), ...LOAD8(3), ...SET(BS),
    ...LOAD8(4), ...SET(RF), ...LOAD8(5), ...SET(GF), ...LOAD8(6), ...SET(BF),
    ...C(0), ...SET(P),
    0x02, 0x40, 0x03, 0x40,                                   // block { loop {
    ...GET(P), ...C(N), GE_U, 0x0d, 0x01,                     //   if (p >= N) break
    ...GET(P), ...C(w), REM_U, ...SET(X),                     //   x = p % w
    ...GET(P), ...C(w), DIV_U, ...SET(Y),                     //   y = p / w
    ...GET(P), ...C(3), MUL, ...SET(BASE),                    //   base = p*3
    ...GET(BASE), ...GET(X), ...GET(RF), MUL, ...GET(FR), ...GET(RS), MUL, ADD, ...C(255), AND, ...ST8(0),   // r
    ...GET(BASE), ...GET(Y), ...GET(GF), MUL, ...GET(FR), ...GET(GS), MUL, ADD, ...C(255), AND, ...ST8(1),   // g
    ...GET(BASE), ...GET(X), ...GET(Y), ADD, ...GET(BF), MUL, ...GET(FR), ...GET(BS), MUL, ADD, ...C(255), AND, ...ST8(2), // b
    ...GET(P), ...C(1), ADD, ...SET(P),                       //   p += 1
    0x0c, 0x00,                                               //   continue
    0x0b, 0x0b,                                               // } }
    ...C(OUT),                                                // return w*h*3
  ];
  return { module: buildRunModule(body, { i32Locals: 11, minPages: 1, maxPages: 1 }), w, h, outputLen: OUT };
}

export function frameInput(frame, style = {}) {
  const b = (v, d) => (v === undefined ? d : v) & 0xff;
  return new Uint8Array([
    frame & 0xff,
    b(style.rSpeed, 3), b(style.gSpeed, 5), b(style.bSpeed, 7),
    b(style.rFreq, 5), b(style.gFreq, 3), b(style.bFreq, 2), 0,
  ]);
}

export function referencePixel(w, frame, style, p) {
  const s = frameInput(frame, style);
  const [, rS, gS, bS, rF, gF, bF] = s;
  const x = p % w, y = Math.floor(p / w);
  return [(x * rF + frame * rS) & 255, (y * gF + frame * gS) & 255, ((x + y) * bF + frame * bS) & 255];
}

// node examples/p2p-video/generator.mjs  -> self-test the module against the JS reference
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { runWasm } = await import(COMPUTE);
  const w = 128, h = 72, style = { rSpeed: 4, gSpeed: 6, bSpeed: 9, rFreq: 7, gFreq: 3, bFreq: 5 };
  const { module, outputLen } = await buildVideoModule({ w, h });
  const frame = 11;
  const out = await runWasm(module, frameInput(frame, style));
  if (out.length !== outputLen) throw new Error(`length ${out.length} != ${outputLen}`);
  for (const p of [0, 1, 127, 128, w * h - 1, 5000]) {
    const [r, g, b] = referencePixel(w, frame, style, p);
    const [R, G, B] = [out[p * 3], out[p * 3 + 1], out[p * 3 + 2]];
    if (r !== R || g !== G || b !== B) throw new Error(`pixel ${p}: wasm (${R},${G},${B}) != ref (${r},${g},${b})`);
  }
  console.log(`self-test PASS: ${module.length}-byte module, ${w}x${h} RGB frame, matches reference at all probes`);
}
