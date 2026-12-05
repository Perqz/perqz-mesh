# Security

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security tab of this
repository). Do not open a public issue. We aim to reply within 5 working days.

## Threat model (0.1)

**Nodes are not trusted with content.** A node can be run by anyone you publish to.

- Blocks are checked against their content ID on every read; a node serving wrong bytes is skipped.
- Sealed files and database entries use AES-256-GCM with keys that never leave the owner. Nodes see block
  sizes, counts and timing, not content.
- Database entries are signed by the single writer and chained by hash. Replicas cannot forge, edit or reorder
  them. They can withhold the newest entries, so recover from several replicas. A writer that signs two
  different entries for one position is detected (`fork`).

**Compute nodes are partly trusted.** WebAssembly jobs get no host functions, must declare a memory maximum,
and are stopped at a time limit, so a job cannot reach the node's files or network. A node can still lie about
a result; `agree()` accepts an output only when a quorum of distinct node keys signed it. Pick nodes from
different operators.

**Requests.** Writes are signed with ed25519 over method, path, time and body hash, and refused outside a
5-minute window. Signatures can be replayed inside that window; the affected writes (storing a block,
registering a log) are idempotent.

**Out of scope for 0.1:** transport encryption (run nodes behind HTTPS), rate limiting and denial of service,
traffic analysis, key rotation for logs.
