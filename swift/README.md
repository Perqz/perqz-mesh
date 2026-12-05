# PerqzMesh for Swift

SwiftPM package for iOS 15+, macOS 12+, tvOS, watchOS and Linux. One dependency: apple/swift-crypto
(re-exports CryptoKit on Apple platforms, BoringSSL elsewhere).

Covers content IDs, canonical JSON, identities and signed objects, sealing, files and storage proofs,
encrypted single-writer logs, the protobuf frame codec, and clients over HTTP (URLSession) and TCP frames
(POSIX sockets). Client calls block, so run them off the main thread.

```swift
.package(url: "https://github.com/sankar2389/perqz-mesh.git", from: "0.1.0") // Package.swift lives in swift/; see note
```

```swift
let me = Mesh.Identity.generate()
let mesh = HTTPMeshClient(peers: ["http://localhost:4931"], identity: me)
let key = Mesh.randomKey()
let file = try Files.add(mesh, Data("hello".utf8), key: key)
let back = try Files.read(mesh, file.root, key: key)
```

Signatures: Apple CryptoKit signs with added randomness, so signatures differ from other languages byte for
byte but verify everywhere. The exact-signature vectors are checked on Linux only.

Note: SwiftPM expects `Package.swift` at a repository root. Until a mirror repo exists, depend on it as a local
package (`.package(path: "…/perqz-mesh/swift")`).

## Test

```sh
swift test
# live node: from the repo root, scripts/live-node.sh with PM_LIVE_HOST_HTTP/PM_LIVE_HOST_TCP set to 127.0.0.1
```
