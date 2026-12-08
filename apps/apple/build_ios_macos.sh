#!/usr/bin/env bash
# Generate Xcode project via XcodeGen and build native iOS (.app/.ipa) & macOS (.app) targets
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
mkdir -p "$ROOT/dist/ios" "$ROOT/dist/macos"

cd "$HERE"
if ! command -v xcodegen >/dev/null 2>&1; then
  brew install xcodegen
fi
xcodegen generate

# 1. Build native macOS SwiftUI app
xcodebuild -project PerqzMesh.xcodeproj -scheme PerqzMesh_macOS -configuration Release \
  -derivedDataPath "$HERE/build_macos" CODE_SIGNING_ALLOWED=NO build
cp -R "$HERE/build_macos/Build/Products/Release/PerqzMesh_macOS.app" "$ROOT/dist/macos/PerqzMeshNative.app"

# 2. Build iOS Simulator & unsigned iOS Device .app bundle (ready foripa/TestFlight signing)
xcodebuild -project PerqzMesh.xcodeproj -scheme PerqzMesh_iOS -configuration Release \
  -sdk iphonesimulator -derivedDataPath "$HERE/build_ios_sim" CODE_SIGNING_ALLOWED=NO build
ditto -c -k --sequesterRsrc --keepParent \
  "$HERE/build_ios_sim/Build/Products/Release-iphonesimulator/PerqzMesh_iOS.app" \
  "$ROOT/dist/ios/PerqzMesh-iOS-Simulator.app.zip"

xcodebuild -project PerqzMesh.xcodeproj -scheme PerqzMesh_iOS -configuration Release \
  -sdk iphoneos -derivedDataPath "$HERE/build_ios_dev" CODE_SIGNING_ALLOWED=NO build
mkdir -p "$HERE/build_ios_dev/Payload"
cp -R "$HERE/build_ios_dev/Build/Products/Release-iphoneos/PerqzMesh_iOS.app" "$HERE/build_ios_dev/Payload/"
(cd "$HERE/build_ios_dev" && zip -qry "$ROOT/dist/ios/PerqzMesh-unsigned.ipa" Payload)

echo "Apple iOS & macOS builds complete:"
ls -lh "$ROOT/dist/macos" "$ROOT/dist/ios"
