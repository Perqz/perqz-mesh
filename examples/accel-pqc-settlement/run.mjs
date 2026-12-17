import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateHybridKemKeyPair,
  generateIdentity,
  openAccelPayloadForNode,
  sealAccelPayloadForNode,
  utf8,
  MeshClient,
  MeshNode,
} from "@perqz/mesh";
import { createHash } from "node:crypto";

function derivePqcCommitment(ed25519Pub, pqAlg, pqPubB64Url) {
  const h = createHash("sha256");
  h.update(Buffer.from(ed25519Pub, "base64url"));
  h.update(Buffer.from(`:${pqAlg}:`, "utf8"));
  h.update(Buffer.from(pqPubB64Url, "base64url"));
  return `pqc1_${h.digest("hex")}`;
}

async function main() {
  const dataDir = await mkdtemp(join(tmpdir(), "pm-accel-pqc-"));
  const hostId = generateIdentity();
  const renterId = generateIdentity();
  const hostKem = generateHybridKemKeyPair();
  const renterKem = generateHybridKemKeyPair();

  const gpuCap = {
    v: 1,
    kind: "gpu",
    vendor: "nvidia",
    model: "RTX 4090",
    count: 1,
    memoryMb: 24576,
    capabilities: { fp16: true, int8: true, tops: 1321 },
  };

  const jobTag = "pm-accel-pqc-demo";

  const node = new MeshNode({
    dataDir,
    identity: hostId,
    publishers: [renterId.publicKey],
    accelerators: [gpuCap],
    accelRunner: {
      async run(_spec, sealedBytes) {
        const envelope = JSON.parse(Buffer.from(sealedBytes).toString("utf8"));
        const plain = openAccelPayloadForNode(hostKem, envelope, jobTag);
        const processed = utf8(`processed:${Buffer.from(plain).toString("utf8").toUpperCase()}`);
        const replyEnv = sealAccelPayloadForNode(renterKem.publicKey, processed, jobTag);
        return utf8(JSON.stringify(replyEnv));
      },
    },
  });

  try {
    await node.start();
    const client = new MeshClient({ peers: [node.url], identity: renterId, replication: 1 });

    // 1. Discover matching GPU node
    const matches = await client.findAccelerators({ kind: "gpu", minMemoryMb: 16384, capabilities: { fp16: true } });
    assert.equal(matches.length, 1);

    // 2. Seal input to host's hybrid KEM public key and store in mesh
    const sealedInput = sealAccelPayloadForNode(hostKem.publicKey, utf8("vanakkam mesh"), jobTag);
    const { cid: inputCid } = await client.putBlock(utf8(JSON.stringify(sealedInput)));

    // 3. Submit pm-accel-1 job
    const spec = {
      v: 1,
      abi: "pm-accel-1",
      image: "ghcr.io/perqz/indic-parler-tts:v1",
      input: inputCid,
      accelerator: { kind: "gpu", minMemoryMb: 16384, capabilities: { fp16: true } },
      privacyTier: "isolated",
    };
    const { output, results } = await client.runAccelJob(spec, { nodes: 1, quorum: 1 });

    // 4. Open sealed output with renter's KEM key pair
    const outBlock = await client.getBlock(output);
    assert.ok(outBlock);
    const replyEnv = JSON.parse(Buffer.from(outBlock).toString("utf8"));
    const finalPlaintext = Buffer.from(openAccelPayloadForNode(renterKem, replyEnv, jobTag)).toString("utf8");
    assert.equal(finalPlaintext, "processed:VANAKKAM MESH");

    // 5. Build settlement payload for perqz-crypto wallet-api (/v1/verify-work-receipt)
    const commitment = derivePqcCommitment(hostId.publicKey, "ml-dsa-65", hostKem.publicKey.x25519);
    const settlementPayload = {
      receipt: results[0],
      capability: matches[0].accelerators[0],
      custody: {
        ed25519PublicKey: hostId.publicKey,
        pqAlg: "ml-dsa-65",
        pqPublicKey: hostKem.publicKey.x25519,
        commitment,
      },
    };
    console.log(
      JSON.stringify(
        {
          ok: true,
          plaintextOutput: finalPlaintext,
          jobId: results[0].job,
          acceleratorId: results[0].acceleratorId,
          commitment,
          settlementReady: Boolean(settlementPayload.receipt && settlementPayload.capability),
        },
        null,
        2,
      ),
    );
  } finally {
    await node.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
