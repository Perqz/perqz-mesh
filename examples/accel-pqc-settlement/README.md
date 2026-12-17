# End-to-End Encrypted `pm-accel-1` + PQC Settlement Example

Demonstrates the full Perqz Mesh → Perqz Crypto flow:

1. A `MeshNode` advertises a signed GPU `AcceleratorCapability` (`@perqz/mesh-accelerate`).
2. `MeshClient.findAccelerators` discovers and verifies the node's capability signature.
3. The renter seals the input payload to the host's hybrid KEM public key (`sealAccelPayloadForNode`).
4. The node unseals the payload in memory, runs the job, seals the output back to the renter (`openAccelPayloadForNode` / `sealAccelPayloadForNode`), and returns a signed `AccelJobReceipt`.
5. Outputs the verified `{ receipt, capability, custody }` payload ready for `perqz-crypto`'s `POST /v1/verify-work-receipt` and `POST /v1/pqc/verify-commitment`.

## Run

```sh
npm run build
node examples/accel-pqc-settlement/run.mjs
```
