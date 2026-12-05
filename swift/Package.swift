// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "PerqzMesh",
    platforms: [.macOS(.v12), .iOS(.v15), .tvOS(.v15), .watchOS(.v8)],
    products: [.library(name: "PerqzMesh", targets: ["PerqzMesh"])],
    dependencies: [.package(url: "https://github.com/apple/swift-crypto.git", "3.0.0"..<"4.0.0")],
    targets: [
        .target(name: "PerqzMesh", dependencies: [.product(name: "Crypto", package: "swift-crypto")]),
        .testTarget(name: "PerqzMeshTests", dependencies: ["PerqzMesh"]),
    ]
)
