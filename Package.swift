// swift-tools-version:5.9
// Swift library of Perqz Mesh. Lives at the repository root so SwiftPM can install it by URL;
// sources are in swift/.
import PackageDescription

let package = Package(
    name: "PerqzMesh",
    platforms: [.macOS(.v12), .iOS(.v15), .tvOS(.v15), .watchOS(.v8)],
    products: [.library(name: "PerqzMesh", targets: ["PerqzMesh"])],
    dependencies: [.package(url: "https://github.com/apple/swift-crypto.git", "3.0.0"..<"4.0.0")],
    targets: [
        .target(name: "PerqzMesh", dependencies: [.product(name: "Crypto", package: "swift-crypto")], path: "swift/Sources/PerqzMesh"),
        .testTarget(name: "PerqzMeshTests", dependencies: ["PerqzMesh"], path: "swift/Tests/PerqzMeshTests"),
    ]
)
