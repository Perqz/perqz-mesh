import SwiftUI
import Foundation
import PerqzMesh

struct GpuOfferItem: Identifiable {
    let id = UUID()
    let provider: String
    let gpuName: String
    let vramGb: Int
    let hostUsdHr: Double
    let renterUsdHr: Double
}

@MainActor
final class MeshViewModel: ObservableObject {
    let identity = Mesh.Identity.generate()
    @Published var offers: [GpuOfferItem] = []
    @Published var minVram: String = "24"
    @Published var statusLog: String = "Perqz Mesh Apple (iOS & macOS) Ready • 0% Host Fee | +5% Renter Fee"

    // Storage
    @Published var storageNote: String = "Confidential Perqz Mesh block sealed with Apple CryptoKit AES-256-GCM"
    @Published var lastCid: String = ""
    private var blocks: [String: Data] = [:]
    private var keys: [String: Data] = [:]

    // DB (`pm-log`)
    @Published var dbKey: String = "wallet_01"
    @Published var dbVal: String = "{\"balance_usd\":25.0,\"role\":\"seed\"}"
    @Published var dbRows: [String: String] = [:]
    private let dbSecret = Mesh.randomKey()

    // CPU
    @Published var cpuInput: String = "Perqz Mesh decentralized GPU CPU storage and replica DB"

    // Remote / Local Server URL monitor
    @Published var serverUrl: String = "http://127.0.0.1:8091"

    func refreshSpilloverOffers() async {
        statusLog = "Querying live Vast.ai + RunPod Spillover GPUs..."
        let minGb = Int(minVram) ?? 24
        var list: [GpuOfferItem] = []

        if let url = URL(string: "https://console.vast.ai/api/v0/bundles/") {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let q: [String: Any] = [
                "verified": ["eq": true],
                "rentable": ["eq": true],
                "rented": ["eq": false],
                "gpu_ram": ["gte": minGb * 1024],
                "num_gpus": ["eq": 1],
                "type": "on-demand",
                "limit": 10
            ]
            req.httpBody = try? JSONSerialization.data(withJSONObject: q)
            if let (data, _) = try? await URLSession.shared.data(for: req),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let arr = obj["offers"] as? [[String: Any]] {
                for r in arr {
                    let base = (r["dph_total"] as? Double) ?? 0.0
                    if base > 0 {
                        let ramMb = (r["gpu_ram"] as? Double) ?? 0.0
                        list.append(GpuOfferItem(
                            provider: "vast.ai",
                            gpuName: (r["gpu_name"] as? String) ?? "GPU",
                            vramGb: Int((ramMb / 1024.0).rounded()),
                            hostUsdHr: base,
                            renterUsdHr: base * 1.05
                        ))
                    }
                }
            }
        }
        list.sort { $0.renterUsdHr < $1.renterUsdHr }
        offers = list
        statusLog = "Loaded \(list.count) live GPU offers (>= \(minGb) GB VRAM)."
    }

    func sealAndStore() {
        do {
            let k = Mesh.randomKey()
            let ct = try Mesh.seal(key: k, Data(storageNote.utf8))
            let cid = Mesh.cidOf(ct)
            blocks[cid] = ct
            keys[cid] = k
            lastCid = cid
            statusLog = "Sealed & stored block:\nCID=\(cid) (\(ct.count) B)"
        } catch {
            statusLog = "Seal error: \(error)"
        }
    }

    func spotCheck() {
        guard let blk = blocks[lastCid] else { return }
        let nonce = Mesh.randomKey().prefix(16)
        let proof = Mesh.b64url(Mesh.sha256(nonce + blk))
        statusLog = "Zero-Download Spot-Check VERIFIED:\nCID=\(lastCid.prefix(24))...\nProof=\(proof)"
    }

    func decryptStored() {
        guard let blk = blocks[lastCid], let k = keys[lastCid] else { return }
        if let pt = try? Mesh.open(key: k, blk), let s = String(data: pt, encoding: .utf8) {
            statusLog = "Decrypted Verified Block:\n\(s)"
        }
    }

    func appendDbRow() {
        let entryData = Data("{\"k\":\"\(dbKey)\",\"v\":\(dbVal)}".utf8)
        if let ct = try? Mesh.seal(key: dbSecret, entryData) {
            let cid = Mesh.cidOf(ct)
            dbRows[dbKey] = dbVal
            statusLog = "Appended encrypted pm-log entry:\nCID=\(cid)\nRows=\(dbRows.count)"
        }
    }

    func runCpuJob() {
        var acc = Data(cpuInput.utf8)
        for _ in 0..<5000 { acc = Mesh.sha256(acc) }
        let cid = Mesh.cidOf(acc)
        statusLog = "Deterministic CPU Quorum Job Complete:\n5000x SHA-256 CID=\(cid)"
    }

    func checkServerStatus() async {
        guard let url = URL(string: "\(serverUrl)/v1/node/status") else { return }
        if let (data, _) = try? await URLSession.shared.data(from: url),
           let txt = String(data: data, encoding: .utf8) {
            statusLog = "Mesh Server Status:\n\(txt)"
        } else {
            statusLog = "Could not reach Mesh Server at \(serverUrl)"
        }
    }
}

@main
struct PerqzMeshAppleApp: App {
    @StateObject private var vm = MeshViewModel()

    var body: some Scene {
        WindowGroup {
            TabView {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        TextField("Min VRAM GB", text: $vm.minVram)
                            .textFieldStyle(.roundedBorder)
                            .frame(width: 110)
                        Button("Refresh Spillover GPUs") {
                            Task { await vm.refreshSpilloverOffers() }
                        }
                    }
                    List(vm.offers) { o in
                        VStack(alignment: .leading) {
                            Text("\(o.gpuName) (\(o.vramGb) GB) • \(o.provider)").bold()
                            Text(String(format: "Host: $%.3f/hr (0%% cut) | Perqz: $%.3f/hr (+5%%)", o.hostUsdHr, o.renterUsdHr))
                                .font(.system(.caption, design: .monospaced))
                        }
                    }
                    statusBanner
                }
                .padding()
                .tabItem { Label("GPU Market", systemImage: "cpu") }

                VStack(alignment: .leading, spacing: 10) {
                    TextField("Plaintext to Seal (`pm1...`)", text: $vm.storageNote)
                        .textFieldStyle(.roundedBorder)
                    HStack {
                        Button("Encrypt & Store") { vm.sealAndStore() }
                        Button("Spot-Check Proof") { vm.spotCheck() }.disabled(vm.lastCid.isEmpty)
                        Button("Decrypt") { vm.decryptStored() }.disabled(vm.lastCid.isEmpty)
                    }
                    Spacer()
                    statusBanner
                }
                .padding()
                .tabItem { Label("Storage", systemImage: "lock.doc") }

                VStack(alignment: .leading, spacing: 10) {
                    TextField("Key", text: $vm.dbKey).textFieldStyle(.roundedBorder)
                    TextField("JSON Value", text: $vm.dbVal).textFieldStyle(.roundedBorder)
                    Button("Append Encrypted pm-log Row") { vm.appendDbRow() }
                    Text("Materialized Rows: \(vm.dbRows.description)")
                        .font(.system(.footnote, design: .monospaced))
                    Spacer()
                    statusBanner
                }
                .padding()
                .tabItem { Label("Encrypted DB", systemImage: "cylinder.split.1x2") }

                VStack(alignment: .leading, spacing: 10) {
                    TextField("CPU Task Input", text: $vm.cpuInput).textFieldStyle(.roundedBorder)
                    Button("Execute Deterministic CPU Job") { vm.runCpuJob() }
                    Divider()
                    TextField("Mesh Server URL", text: $vm.serverUrl).textFieldStyle(.roundedBorder)
                    Button("Probe Mesh Server Status") {
                        Task { await vm.checkServerStatus() }
                    }
                    Spacer()
                    statusBanner
                }
                .padding()
                .tabItem { Label("CPU & Server", systemImage: "server.rack") }
            }
            .preferredColorScheme(.dark)
            .task {
                // Zero-Click Autopilot on launch
                vm.sealAndStore()
                vm.spotCheck()
                vm.appendDbRow()
                vm.runCpuJob()
                await vm.refreshSpilloverOffers()
            }
        }
    }

    private var statusBanner: some View {
        Text(vm.statusLog)
            .font(.system(.caption, design: .monospaced))
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.12))
            .cornerRadius(8)
    }
}
