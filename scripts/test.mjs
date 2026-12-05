// Runs every compiled test file (Node 20's --test does not expand globs).
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const files = [];
for (const pkg of readdirSync("packages")) {
  const dist = join("packages", pkg, "dist");
  try {
    for (const f of readdirSync(dist)) if (f.endsWith(".test.js")) files.push(join(dist, f));
  } catch {
    /* not built */
  }
  const testDir = join("packages", pkg, "test");
  try {
    for (const f of readdirSync(testDir)) if (f.endsWith(".test.mjs")) files.push(join(testDir, f));
  } catch {
    /* no plain-js tests */
  }
}
if (!files.length) {
  console.error("no compiled tests found; run npm run build first");
  process.exit(1);
}
const r = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(r.status ?? 1);
