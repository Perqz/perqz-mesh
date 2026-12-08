#!/usr/bin/env bash
# Build macOS PerqzMesh.app + PerqzMesh-macOS.dmg (Desktop + Native SwiftUI Apple target)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DIST="$ROOT/dist/macos"
mkdir -p "$DIST"

cd "$ROOT/python"
python3 -m venv .venv-macos
.venv-macos/bin/pip install --upgrade pip
.venv-macos/bin/pip install "cryptography>=41" "pywebview>=5" pyinstaller

.venv-macos/bin/pyinstaller --noconfirm --clean --windowed \
  --name PerqzMesh \
  --osx-bundle-identifier in.perqz.meshapp \
  --paths "$ROOT/python" \
  --exclude-module torch --exclude-module transformers --exclude-module numpy \
  --distpath "$DIST" \
  --workpath "$ROOT/python/build_macos" \
  --specpath "$ROOT/python/build_macos" \
  "$ROOT/python/perqz_gpu_app.py"

if command -v hdiutil >/dev/null 2>&1; then
  hdiutil create -volname "Perqz Mesh" -srcfolder "$DIST/PerqzMesh.app" -ov -format UDZO "$DIST/PerqzMesh-macOS.dmg"
fi

echo "macOS build ready in $DIST:"
ls -lh "$DIST"
