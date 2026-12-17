# Perqz Mesh — uTorrent-Style GPU Compute Marketplace & Competitive Fee Report

**Date:** 2026-12-08  
**Existing Repo:** `C:\Product\perqz-mesh` (`github.com/Perqz/perqz-mesh`, `@perqz/mesh`, `@perqz/mesh-node`, `perqz-mesh`)

---

## 1. Are There Similar Services Already?

**Yes.** Several platforms let users rent out idle GPUs or hire GPU compute, though **none** combine a dead-simple uTorrent-style desktop experience + encrypted multi-transport mesh (`perqz-mesh`) + fiat/local payouts without crypto friction:

| Platform | What It Does | Strengths | Gaps / Limitations |
| :--- | :--- | :--- | :--- |
| **Vast.ai** | P2P open auction marketplace for independent GPU hosts (gaming rigs to data centers). | Hosts set their own hourly prices; strong raw price/performance. | Docker/SSH-heavy UX (not uTorrent-simple for non-technical GPU owners); no built-in encrypted split-compute privacy on consumer rigs. |
| **RunPod** | Hybrid cloud: **Secure Cloud** (managed datacenters) + **Community Cloud** (third-party hosts). | Polished developer UX, serverless endpoints, templates. | Centralized billing & opaque platform spread on Community Cloud; datacenter-focused onboarding. |
| **Salad (Salad.io)** | Distributed consumer GPU grid (mostly gaming PCs) running containers via Salad Container Engine. | Very simple desktop app for gamers ("install and earn"). | Opaque spread between enterprise price and host payout; consumer nodes lack hardware TEEs for sensitive data. |
| **io.net** | DePIN GPU aggregator pooling consumer + enterprise GPUs with $IO token incentives. | Large advertised GPU supply; low protocol reservation fee. | Heavy Web3/token complexity ($IO emissions, crypto wallets) for mainstream users. |
| **Akash Network** | Cosmos-based decentralized reverse-auction "Supercloud" for Docker workloads (SDL). | Open-source, low protocol take rate, reverse-auction pricing. | CLI/SDL & blockchain wallet friction ($AKT / ACT); oriented toward DevOps teams rather than 1-click desktop users. |
| **Render Network** | Decentralized GPU network originally for 3D OctaneRender, expanding into AI jobs. | Established creator/rendering network with cryptographic job verification. | Historically rendering-focused; token-gated ecosystem. |

---

## 2. Platform Fee & Commission Comparison (All Platforms vs. Perqz Mesh)

| Platform | Marketplace Model | Host Pricing Control | Platform Fee / Take Rate | Payment & Payout Rails |
| :--- | :--- | :--- | :--- | :--- |
| **Vast.ai** | P2P Open Auction | Host sets exact hourly rate | **0% direct host cut** (monetizes via storage, bandwidth, and verified partner margins) | Fiat (Stripe / PayPal / Wise) |
| **RunPod** | Managed + P2P Community | Platform-tiered / host-influenced | **Proprietary spread** built into retail hourly price | Fiat / Platform Credits |
| **Salad** | Consumer GPU Grid | Platform-managed priority tiers | **Spread-based** (retains difference between enterprise rate & Chef payout) | Salad Balance / Payouts |
| **io.net** | DePIN Aggregator | Dynamic network matching | **~0.25% reservation fee** + **~2% card/Stripe fee** (+ $IO token incentives) | USDC or $IO |
| **Akash** | Decentralized Reverse-Auction | Provider competitive bidding | **Variable on-chain Take Rate** (discounted for $AKT vs. USD credits) | $AKT / ACT |
| **Perqz Mesh (Recommended)** | **uTorrent-style P2P Mesh (`perqz-mesh`)** | **Host sets rate or Auto-Market** | **5% flat platform fee** *(or **0% Host Fee + 5% Renter Fee** to attract GPU supply fast)* | **Fiat (Stripe / UPI / Bank) + Optional USDC** |

### Why **0% Host Fee + 5% Renter Fee** (or 5% Flat) Wins
- **Attracts GPU supply immediately:** Gamers/workstation owners see "Keep 100% of your hourly rate" (matching Vast.ai's host-side pitch, with Salad-level 1-click simplicity).
- **Beats managed clouds on price:** Even with a 5% renter fee, P2P consumer/SMB GPUs cost **40–70% less** than AWS/GCP/RunPod Secure Cloud.
- **Zero crypto friction required:** Unlike io.net/Akash, users can pay and withdraw in INR/USD (UPI/Stripe) while optionally supporting USDC.

---

## 3. "Compute Without Sharing Raw Data" — Architecture on `perqz-mesh`

### What `C:\Product\perqz-mesh` Already Gives You
From `C:\Product\perqz-mesh\README.md`:
- **Chunked Encrypted Storage:** Files split into SHA-256 chunks, encrypted *before* leaving the sender's machine, with spot-check proofs.
- **Sandboxed Compute (`pm-wasm-1`):** Deterministic jobs with no filesystem/network/clock access, signed results, and multi-node quorum agreement.
- **7 Transports Ready:** HTTP, TCP, WebSocket, WebRTC data channels (NAT traversal for home GPUs!), Janus, MQTT, gRPC.
- **Cross-Platform SDKs:** `@perqz/mesh`, `@perqz/mesh-node`, `@perqz/mesh-web`, Python, Go, Rust, Java/Kotlin, C#, Swift.

### What to Add for the uTorrent-Style GPU App
1. **GPU Worker Sandbox (Replacing CPU-only `pm-wasm-1` for ML/AI):**
   - Run GPU jobs inside an isolated Docker/Firecracker/WSL2 container (`--gpus all --network=none --read-only` + in-memory `tmpfs`).
   - **Zero disk writes:** Inputs decrypt only in container RAM/VRAM and vanish immediately when the job finishes.
2. **Two Privacy Tiers (Compute Without Exposing Raw Data):**
   - **Tier 1 — Consumer GPUs (RTX 3060/4090):**
     - Payload encrypted end-to-end with an ephemeral session key; decrypted only inside the isolated container memory; output encrypted with the job-runner's public key before leaving VRAM/RAM.
     - **Split / Sharded Inference & Quorum Verification:** Leverage `perqz-mesh` quorum/chunking so sensitive batch jobs or model layers can be split across nodes — no single host holds the full dataset.
   - **Tier 2 — Enterprise Confidential GPUs (H100/B200 + AMD SEV-SNP / Intel TDX):**
     - Hardware **Trusted Execution Environments (TEEs)** with cryptographic remote attestation so even a host with physical root access cannot inspect weights, prompts, or data in memory.
3. **uTorrent-Style Desktop App UX:**
   - **Seeding / Earn Mode:** Toggle "Share GPU", pick max VRAM/GPU % (e.g. only when PC is idle), see live jobs, GPU temp/load, and real-time earnings/hr.
   - **Leeching / Hire Mode:** Pick model/job (e.g. *Indic-Parler-TTS / Fish Speech Tamil voice server*, Whisper, LLM inference, batch video/3D), choose privacy tier, stream inputs over `perqz-mesh` WebRTC/TCP, receive encrypted outputs.
   - **Perfect Synergy with Perqzi Voice:** Host your own **Indic-Parler-TTS / Fish Speech** Tamil voice node on `perqz-mesh` and plug its URL directly into `companion_device_chat.py --custom-tts-url` or the desktop app's **Custom Self-Hosted TTS URL** box!

---

## 4. Cold-Start Strategy: Aggregating Jobs & GPUs From Existing Platforms

To avoid the two-sided marketplace "chicken-and-egg" problem, Perqz Mesh can integrate with existing networks on **both** the Demand side (pulling jobs for GPU hosts) and the Supply side (pulling GPUs for job runners):

### A. Pulling Existing JOBS (So GPU Hosts Earn on Day 1)

1. **Direct Open-Orderbook / Open-Queue Integration (Permissionless — Fully Possible):**
   - **Akash Network:** Akash publishes every compute request on a public on-chain order book (`EventOrderCreated`). Perqz Mesh can run a **Pooled Provider / Bid Engine Gateway** that bids on open Akash GPU orders automatically, dispatches the container to matching `perqz-mesh` hosts, converts `$AKT` / `ACT` in the background, and pays the host in fiat (UPI / Stripe) — hiding all blockchain/Kubernetes complexity from the desktop user.
   - **Nosana & Golem (`yagna`):** Both operate permissionless decentralized task/AI-inference queues. A `perqz-mesh` worker adapter can pull open inference/rendering jobs directly from Nosana markets and Golem requestors whenever native `perqz-mesh` demand is low.

2. **Closed Marketplaces (Vast.ai, Salad, RunPod, io.net — Fallback / Profit-Switcher Mode):**
   - Closed platforms **do not** expose a public API to scrape or pull their customer jobs outside their own host daemon (because of security/SLA controls).
   - **Workaround ("Profit-Switcher" like NiceHash):** When a host's GPU has no active `perqz-mesh` job, the desktop app can optionally idle-fill via open networks (Nosana/Golem/Akash) or Linux host agents (Vast.ai), and automatically switch to higher-paying native `perqz-mesh` jobs as soon as one arrives.

### B. Pulling Existing GPUs (So Job Runners Never Wait for Supply)

- **Vast.ai, RunPod, TensorDock, Lambda, and Akash** all expose **public REST/SDK APIs** to query live GPU inventory/pricing and launch Docker containers programmatically (the model used by **SkyPilot** and **Prime Intellect**).
- If a user hires compute in the Perqz app and no peer `perqz-mesh` GPU matches, Perqz can automatically **spill over** the encrypted container to the cheapest live GPU across Vast.ai / RunPod / Akash via API — guaranteeing 100% job fulfillment from day one.

---

## 5. Implementation Status (2026-12-17)

- **Shipped in `@perqz/mesh-accelerate` & `@perqz/mesh-node`:**
  - Signed `AcceleratorCapability` (`gpu | npu | tpu | fpga | other`, vendor, model, count, `memoryMb`, capabilities map) advertised via `GET /v1/info` and `InfoResponse.accelerators_json`.
  - Renter matching (`MeshClient.findAccelerators`, `matchNodeAccelerators`) and concurrency/busy slot tracking (`accelBusy`, `503 accelerator_busy`).
  - `pm-accel-1` job spec, signed `AccelJobReceipt`, `agreeAccel` quorum checking, `DockerAccelRunner` (`--network=none --read-only --tmpfs` + stdin/stdout streaming), and `detectAccelerators` (`nvidia-smi` probe).
  - Post-quantum hybrid payload sealing (`X25519 + ML-KEM-768` + AES-256-GCM bound to `pm-accel-1:<jobId>`) and dual `Ed25519 + ML-DSA-65` signature hooks in `@perqz/mesh-core`.
- **Cross-repo settlement bridge (`C:\Product\perqz-crypto`):**
  - `AccelJobReceipt`s map directly to `perqz-crypto`'s work-based issuance model (read-only receipt verification in `wallet-api/src/server.mjs`).
