// Microbenchmark runner for Perqz Mesh vs GunDB vs OrbitDB.
//
//   node bench/run.mjs            # run every adapter that is installed
//   node bench/run.mjs mesh       # run only the named adapter(s)
//
// Perqz Mesh always runs (it is this repo). Gun and OrbitDB run only if their packages are installed
// (`cd bench && npm install`); otherwise they are reported as skipped. Results print as a table and are written
// to bench/results.json. Numbers are indicative, not a leaderboard — the capability matrix in bench/README.md is
// the primary comparison.
import { writeFile } from "node:fs/promises";

const ADAPTERS = ["mesh", "gun", "orbitdb"];
const only = process.argv.slice(2);
const chosen = only.length ? ADAPTERS.filter((a) => only.includes(a)) : ADAPTERS;

const LAT_SAMPLES = 50;
const THROUGHPUT_OPS = 500;
const COLD_ENTRIES = 500;
const OFFLINE_OPS = 100;

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const ms = (n) => (n == null ? "—" : `${n.toFixed(2)} ms`);

async function timed(fn) {
  const t0 = performance.now();
  const out = await fn();
  return { ms: performance.now() - t0, out };
}

async function benchOne(name) {
  const mod = await import(`./adapters/${name}.mjs`);
  let inst;
  try {
    inst = await mod.create();
  } catch (e) {
    return { name: mod.meta.name, skipped: String(e?.message || e), capabilities: mod.meta.capabilities };
  }

  const r = { name: mod.meta.name, capabilities: mod.meta.capabilities };
  try {
    // 1) Write -> remote-read latency.
    const lat = [];
    for (let i = 0; i < LAT_SAMPLES; i++) {
      const t0 = performance.now();
      await inst.put(`k${i}`, { i, at: Date.now() });
      // read back from the remote handle until the value is visible
      let v;
      for (let tries = 0; tries < 200; tries++) {
        v = await inst.get(`k${i}`);
        if (v !== undefined && v !== null) break;
      }
      lat.push(performance.now() - t0);
    }
    r.latencyP50 = pct(lat, 50);
    r.latencyP95 = pct(lat, 95);

    // 2) Local write throughput.
    const tp = await timed(async () => {
      for (let i = 0; i < THROUGHPUT_OPS; i++) await inst.put(`t${i}`, { i });
    });
    r.throughputOpsPerSec = (THROUGHPUT_OPS / tp.ms) * 1000;
    r.bytesPerOp = inst.bytes() == null ? null : inst.bytes() / (LAT_SAMPLES + THROUGHPUT_OPS);

    // 3) Cold-start sync: a fresh reader materializes the whole dataset.
    for (let i = 0; i < COLD_ENTRIES; i++) await inst.put(`c${i}`, { i });
    const cold = await timed(() => inst.coldStart?.());
    r.coldStartMs = inst.coldStart ? cold.ms : null;

    // 4) Offline -> reconnect convergence.
    if (inst.offlineConverge) {
      const off = await inst.offlineConverge(OFFLINE_OPS);
      r.offlineConvergeMs = off.ms;
      r.offlineConverged = off.converged;
    } else {
      r.offlineConvergeMs = null;
    }
  } finally {
    await inst.close?.();
  }
  return r;
}

const results = [];
for (const name of chosen) {
  process.stdout.write(`running ${name} … `);
  try {
    const r = await benchOne(name);
    results.push(r);
    console.log(r.skipped ? `skipped (${r.skipped})` : "done");
  } catch (e) {
    console.log(`error: ${e?.message || e}`);
    results.push({ name, error: String(e?.message || e) });
  }
}

console.log("\n=== Results ===");
const head = ["adapter", "lat p50", "lat p95", "ops/sec", "bytes/op", "cold-start", "offline"];
const rows = results.map((r) =>
  r.skipped || r.error
    ? [r.name, r.skipped ? "skipped" : "error", "", "", "", "", ""]
    : [
        r.name,
        ms(r.latencyP50),
        ms(r.latencyP95),
        r.throughputOpsPerSec?.toFixed(0) ?? "—",
        r.bytesPerOp == null ? "—" : r.bytesPerOp.toFixed(0),
        ms(r.coldStartMs),
        r.offlineConvergeMs == null ? "—" : `${ms(r.offlineConvergeMs)}${r.offlineConverged ? " ✓" : " ✗"}`,
      ],
);
const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => String(row[i]).length)));
const line = (cols) => cols.map((c, i) => String(c).padEnd(widths[i])).join("  ");
console.log(line(head));
console.log(widths.map((w) => "-".repeat(w)).join("  "));
for (const row of rows) console.log(line(row));

await writeFile(new URL("./results.json", import.meta.url), JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
console.log("\nwrote bench/results.json");
