#!/usr/bin/env bash
# Build standalone Linux x86_64 binary + AppImage for Perqz Mesh Super-Client
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DIST="$ROOT/dist/linux"
mkdir -p "$DIST"

cd "$ROOT/python"
python3 -m venv .venv-linux
.venv-linux/bin/pip install --upgrade pip
.venv-linux/bin/pip install "cryptography>=41" "pywebview>=5" pyinstaller

.venv-linux/bin/pyinstaller --noconfirm --clean --onefile --windowed \
  --name PerqzMesh \
  --paths "$ROOT/python" \
  --exclude-module torch --exclude-module transformers --exclude-module numpy \
  --distpath "$DIST" \
  --workpath "$ROOT/python/build_linux" \
  --specpath "$ROOT/python/build_linux" \
  "$ROOT/python/perqz_gpu_app.py"

chmod +x "$DIST/PerqzMesh"

# Package portable AppDir + .tar.gz (and AppImage if appimagetool is on PATH)
APPDIR="$DIST/PerqzMesh.AppDir"
mkdir -p "$APPDIR/usr/bin"
cp "$DIST/PerqzMesh" "$APPDIR/usr/bin/PerqzMesh"
ln -sf "usr/bin/PerqzMesh" "$APPDIR/AppRun"

cat > "$APPDIR/PerqzMesh.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Perqz Mesh
Exec=PerqzMesh
Icon=perqz-mesh
Categories=Network;Utility;Development;
Terminal=false
EOF

tar -C "$DIST" -czf "$DIST/PerqzMesh-linux-x86_64.tar.gz" PerqzMesh
if command -v appimagetool >/dev/null 2>&1; then
  ARCH=x86_64 appimagetool "$APPDIR" "$DIST/PerqzMesh-x86_64.AppImage"
fi

echo "Linux build ready in $DIST:"
ls -lh "$DIST"
