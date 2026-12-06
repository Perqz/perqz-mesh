// GunDB adapter. Dynamic-imports `gun`; if it is not installed the runner skips this adapter (run
// `npm install` inside bench/ to enable it). Topology: a localhost WebSocket relay with a separate writer and
// reader peer, so a read crosses the relay. Gun is a CRDT graph (last-write-wins by its own HAM clock); by
// default data is plaintext and the relay can read it (contrast: Mesh seals every entry, so its relay cannot).
import { createServer } from "node:http";

export const meta = {
  name: "gun",
  capabilities: {
    encryptedAtRest: false, // SEA is opt-in and per-field
    untrustedRelay: false, // relay sees plaintext graph
    signedEntries: false, // only with SEA
    forkDetection: false,
    singleWriter: false,
    multiWriter: true,
    snapshots: false,
    offlineOutbox: true, // offline writes queue and sync on reconnect
    liveSubscriptions: true, // .on()
  },
};

export async function create() {
  let Gun;
  try {
    Gun = (await import("gun")).default ?? (await import("gun"));
  } catch {
    throw new Error("skip: gun is not installed");
  }
  await import("gun/gun.js").catch(() => {});

  const port = 8765 + Math.floor(Math.random() * 1000);
  const server = createServer();
  Gun({ web: server });
  await new Promise((r) => server.listen(port, r));
  const peers = [`http://localhost:${port}/gun`];

  const gunW = Gun({ peers });
  const gunR = Gun({ peers });
  const root = () => gunW.get("bench");

  const get = (gun, k) =>
    new Promise((resolve) => {
      let done = false;
      gun
        .get("bench")
        .get(k)
        .once((v) => {
          if (done) return;
          done = true;
          resolve(v);
        });
      setTimeout(() => {
        if (!done) {
          done = true;
          resolve(undefined);
        }
      }, 2000);
    });

  return {
    async put(k, v) {
      await new Promise((resolve) => root().get(k).put(v, () => resolve()));
    },
    async get(k) {
      return get(gunR, k);
    },
    bytes() {
      return null; // Gun does not expose a clean on-wire byte count
    },
    async coldStart() {
      const fresh = Gun({ peers });
      // Touch the root so the fresh peer syncs it.
      await new Promise((resolve) => fresh.get("bench").once(() => resolve()));
      return null;
    },
    offlineConverge: null, // not wired for this adapter
    async close() {
      await new Promise((r) => server.close(r));
    },
  };
}
