# Perqz Mesh protocol, version 1

This document is the contract between implementations. Any language that follows it can store, fetch, verify,
compute and replicate with every other Perqz Mesh node and client. [`vectors.json`](vectors.json) holds test
data each implementation must reproduce (hashes, signatures, protobuf bytes) or verify (sealed data).
[`../proto/perqz/mesh/v1/mesh.proto`](../proto/perqz/mesh/v1/mesh.proto) defines the wire messages.

Keywords MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Encodings

- **base64url**: RFC 4648 §5, no padding. Used for keys, signatures, nonces and sealed log data.
- **base32**: RFC 4648 §6 alphabet in lower case (`a-z2-7`), no padding. Used in content IDs.
- **hex**: lower case. Used in request signing only.
- **UTF-8** for all text.

## 2. Content IDs

`cid = "pm1" + base32(sha256(bytes))` (55 characters). The same bytes give the same ID everywhere. A reader
MUST hash every block it receives and reject a block whose hash does not match the ID it asked for.
Regex: `^pm1[a-z2-7]{52}$`.

## 3. Canonical JSON

Everything that is hashed or signed is serialised as canonical JSON:

- object keys sorted by UTF-16 code units (the JavaScript default sort), no duplicate keys;
- no whitespace; fields whose value is absent/undefined are omitted (`null` is kept);
- strings escaped as JSON.stringify does (`"`, `\`, control characters; non-ASCII kept as UTF-8);
- numbers in hashed or signed structures MUST be integers within ±(2^53−1), written without exponent or
  fraction. (Free-form values inside encrypted log operations may be any JSON.)

## 4. Identities and signatures

- Keys are **ed25519** (RFC 8032). A public key is written as base64url of its raw 32 bytes. The reference
  implementation stores the private key as base64url PKCS#8 DER; any format is fine locally.
- `nodeId = "pmn" + base32(first 16 bytes of sha256(raw public key))`.
- **Signed object:** take the object, set `signer` to the public key, serialise with canonical JSON
  (without `sig`), sign those bytes, and add `sig` (base64url). To verify, remove `sig`, re-serialise, verify
  against `signer`.

## 5. Sealing

AES-256-GCM, 32-byte key, 12-byte random IV, 16-byte tag. Sealed bytes = `iv | ciphertext | tag`. Optional
additional authenticated data (AAD) is used by logs (§8) and accelerated jobs (§7.1).

## 5.1 Post-Quantum Hybrid Key Encapsulation & Dual Signatures

- **Hybrid KEM (`SealedEnvelope`):** To protect ephemeral session keys against "Harvest Now, Decrypt Later",
  senders encapsulate a 32-byte AES-256-GCM key using `X25519` (`x25519-hkdf-sha256`) or hybrid
  `X25519 + ML-KEM-768` (FIPS 203, `x25519+ml-kem-768`), mixing secrets via `HKDF-SHA256` with info
  `"pm-hybrid-kem:1"`.
- **Dual Signatures (`HybridSigned`):** Long-lived signed objects (`AcceleratorCapability`, `AccelJobReceipt`,
  `LogGenesis`, `LogEntry`) MAY carry optional `pqAlg` (e.g. `"ml-dsa-65"`), `pqSigner`, and `pqSig` over
  canonical JSON of the object including `signer` and `sig`. Verifiers check Ed25519 always and the PQC
  signature whenever `pqSig` is present.

## 6. Blocks, files and proofs

- A **block** is at most 1,114,112 bytes (1 MiB + 64 KiB).
- A **file** is split into chunks of `chunkSize` bytes (default 262,144; at most 1 MiB). Each chunk is a block,
  sealed first when the file is encrypted. The **manifest** is a block of canonical JSON:
  `{"v":1,"type":"file","size":N,"chunkSize":C,"chunks":[cid...]}` plus `"name"`/`"mime"` for plain files or
  `"encrypted":true` for sealed ones (sealed manifests carry no name or type). The file's address is the
  manifest's cid. A reader MUST check the reassembled size.
- **Storage proof:** challenge `{cid, nonce}` (nonce = base64url of 16 random bytes); answer =
  base64url(sha256(nonce bytes | block bytes)).

## 7. Compute jobs (`pm-wasm-1`)

- Job spec (canonical JSON): `{"v":1,"abi":"pm-wasm-1","module":cid,"input":cid}` with optional
  `"limits":{"timeoutMs","maxInputBytes","maxOutputBytes","maxMemoryMb"}`. `jobId = cid(canonical spec)`.
- The module MUST import nothing, MUST define and export `memory` with a declared maximum, and MUST export
  `run(i32 inputLength) -> i32 outputLength`. The host grows memory to fit the input, writes it at offset 0,
  calls `run`, and reads the output from offset 0. Nodes MUST enforce a time limit and refuse modules whose
  declared maximum exceeds their memory limit.
- Result: signed object `{"v":1,"job":jobId,"output":cid,"outputSize":n,"ms":n}`. Clients accept an output
  only when at least `quorum` results from distinct signers agree.

## 7.1 Hardware accelerators and accelerated jobs (`pm-accel-1`)

- **Accelerator capability** (signed object, canonical JSON):
  `{"v":1,"kind":"gpu"|"npu"|"tpu"|"fpga"|"other","vendor":s,"model":s,"count":n,"memoryMb":n,"capabilities":{...}}`.
  `count` and `memoryMb` MUST be positive integers; numeric values inside `capabilities` MUST be safe integers
  per §3. Nodes advertise signed capabilities in `GET /v1/info` (`accelerators` array, plus
  `capabilities.accelerate: true`) and in `InfoResponse.accelerators_json` (field 9). Renters MUST verify
  each capability signature and check `signer == info.publicKey`.
- **Accelerated job spec (`pm-accel-1`)** (canonical JSON):
  `{"v":1,"abi":"pm-accel-1","image":s,"input":cid,"accelerator":{"kind":...,"minMemoryMb":n,"minCount":n,"vendor":s,"model":s,"capabilities":{...}}}`
  with optional `"entrypoint":[s...]`, `"privacyTier":"isolated"|"tee"`, and `"limits":{...}`.
  `jobId = cid(canonical spec)`. `pm-wasm-1` (§7) is unchanged.
- **Accelerated job receipt**: signed object
  `{"v":1,"abi":"pm-accel-1","job":jobId,"output":cid,"outputSize":n,"ms":n,"acceleratorId":cid}`.
  `acceleratorId` is the CID of the unsigned canonical `AcceleratorCapability` that executed the job.

## 8. Logs (databases)

- Genesis (canonical JSON): `{"v":1,"type":"pm-log","name":s,"writer":publicKey,"created":unixMs}`.
  `logId = cid(canonical genesis)`.
- Entry: signed object `{"v":1,"log":logId,"seq":n,"prev":entryId|null,"ts":unixMs,"data":b64url}` where
  `seq` starts at 1, `prev` is the previous entry's id (`entryId = cid(canonical entry including signer and
  sig)`), and `data` = seal(key, canonicalJson(ops), aad = UTF-8 `"pm-log:<logId>:<seq>"`).
- Ops: `[{"t":table,"k":key,"v":value}]`; `v = null` deletes.
- A replica MUST accept an entry only if: `log` matches, `signer == genesis.writer`, the signature verifies,
  `seq == previous seq + 1`, and `prev` equals the previous entry id. Two valid entries for one `seq` are a
  **fork**: report it. To recover, fetch from several replicas, keep each one's longest valid prefix, take the
  longest, and fail on a fork.

## 9. Request authentication

Writes (store a block, register a log, run a job) carry an ed25519 signature over:

```
pm-req:1\n<METHOD>\n<path including query>\n<ts>\n<hex sha256 of body>
```

`ts` is unix milliseconds as a decimal string. Nodes MUST refuse signatures more than 5 minutes from their
clock and keys not on their publisher list. Over HTTP: headers `x-pm-key`, `x-pm-ts`, `x-pm-sig`. Over frames:
METHOD = `RPC`, path = `/v1/rpc/<Method>`, body = the frame payload, carried in `Frame.auth`.

## 10. HTTP API

| Method and path                        | Body / reply                                                  | Auth |
| -------------------------------------- | ------------------------------------------------------------- | ---- |
| `GET /v1/info`                          | `{protocol, version, nodeId, publicKey, capabilities, accelerators, open}` |      |
| `GET /v1/peers`                         | `{peers: [url]}`                                              |      |
| `GET` or `HEAD /v1/blocks/<cid>`        | raw bytes                                                     |      |
| `PUT /v1/blocks?cid=<expected>`         | raw bytes → `{cid}`                                           | yes  |
| `POST /v1/challenge`                    | `{cid, nonce}` → `{answer}`                                   |      |
| `POST /v1/jobs`                         | `{spec}` → `{result}`                                         | yes  |
| `POST /v1/logs`                         | `{genesis}` → `{log}`                                         | yes  |
| `GET /v1/logs/<id>`                     | `{genesis, length, head}`                                     |      |
| `GET /v1/logs/<id>/entries?since=n`     | `{entries}` (at most 1000)                                    |      |
| `POST /v1/logs/<id>/entries`            | `{entries}` → `{added, length}` (entries prove themselves)    |      |
| `POST /v1/webrtc`                       | `{offer: sdp}` → `{answer: sdp}` (§11.3)                      |      |
| `GET /v1/ws` (Upgrade)                  | WebSocket, subprotocol `perqz-mesh.v1` (§11.2)                |      |

Errors: JSON `{error: code, message}` with 400 (bad input), 401 (`unauthorized`), 403 (`forbidden`), 404
(`not_found`, `unknown_log`), 413 (`too_large`), 501 (`compute_disabled`), 507 (`storage_full`).

## 11. Framed transports

Every framed transport carries `Frame` messages from `mesh.proto`: a request has `response=false`, an `id`
chosen by the caller, `method` and protobuf `payload`; the answer has the same `id`, `response=true`, and either
`payload` or `error`. Calls may be in flight concurrently. Signed JSON objects travel as their canonical JSON
bytes (`*_json` fields).

1. **TCP:** each frame is prefixed by its length as an unsigned LEB128 varint. Maximum frame 8 MiB.
2. **WebSocket:** `GET /v1/ws`, subprotocol `perqz-mesh.v1`; one binary message = one frame.
3. **WebRTC data channel:** label `perqz-mesh.v1`, ordered, reliable. Signalling: the caller POSTs its offer
   (all ICE candidates included) to `/v1/webrtc` and applies the returned answer. Frames are split into
   pieces of at most 16 KiB: each piece is one data-channel message whose first byte is `1` (more pieces
   follow) or `0` (last piece).
4. **Janus (`janus.plugin.textroom`):** each peer joins a text room with its nodeId (or any unique name) as
   username. Frames are split into pieces as in 11.3 (8 KiB), and each piece is sent as a private room message
   to the other peer with text `"pm1:" + base64(piece)`.
5. **gRPC:** `service Mesh` in `mesh.proto` MAY be served with standard gRPC; requests needing auth then carry
   the §9 signature (METHOD `RPC`, path `/v1/rpc/<Method>`) in metadata `x-pm-key`, `x-pm-ts`, `x-pm-sig`.

## 12. Conformance

An implementation is conformant for a part when it reproduces or verifies every matching section of
`vectors.json`: `cid`, `base32`, `canonicalJson`, `identity`, `signature` (byte-exact, ed25519 is
deterministic), `signedObject`, `seal` (open), `file` (root and chunks), `encryptedFile` (read back),
`challenge`, `request`, `job` (jobId; output if it runs WebAssembly), `log` (verify chain, decrypt, state),
and `protobuf` (byte-exact).
