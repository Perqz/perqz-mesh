# Perqz Mesh — Cross-Platform Super-Client Apps

Unified client for **GPU Compute (Peer + Spillover API)**, **Decentralized Encrypted Storage (`pm1...`)**, **Decentralized Encrypted DB (`pm-log`)**, **Deterministic CPU Compute**, and **Mesh Server / Seed Node (`0% Host Fee | +5% Renter Fee`)**.

---

## Platform Artifacts & Builders

| Platform | Target / Output | Local / CI Builder |
| :--- | :--- | :--- |
| **Windows (`.exe`)** | `dist/windows/PerqzMesh.exe` | Built locally via `python/.venv/Scripts/pyinstaller.exe` from `python/perqz_gpu_app.py` |
| **Android (`.apk`)** | `dist/android/PerqzMesh-debug.apk` | Native Kotlin + Jetpack Compose app in `apps/android/` (`./gradlew assembleDebug`) |
| **macOS (`.app` / `.dmg`)** | `dist/macos/PerqzMesh.app`, `PerqzMesh-macOS.dmg`, `PerqzMeshNative.app` | `bash apps/packaging/build_macos.sh` & SwiftUI native `bash apps/apple/build_ios_macos.sh` |
| **Linux (`x86_64` / `.AppImage`)** | `dist/linux/PerqzMesh`, `PerqzMesh-linux-x86_64.tar.gz`, `.AppImage` | `bash apps/packaging/build_linux.sh` |
| **iOS (`.ipa` / `.app`)** | `dist/ios/PerqzMesh-unsigned.ipa`, `PerqzMesh-iOS-Simulator.app.zip` | Native SwiftUI (`apps/apple/Sources/PerqzMeshApp.swift` + `PerqzMesh` SwiftPM package) via `bash apps/apple/build_ios_macos.sh` |

Automated 5-OS build matrix: [`.github/workflows/build-all-apps.yml`](../.github/workflows/build-all-apps.yml).
