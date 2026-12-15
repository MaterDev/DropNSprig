#!/bin/zsh
# Builds a shareable package: dist/CheckerWater-<version>.zip holding CheckerWater.app (universal,
# Apple silicon and Intel), Install.command, Uninstall.command and a README.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
VERSION="${1:-1.0}"
MINOS=26.0
OUT="$ROOT/dist/CheckerWater"
APP="$OUT/CheckerWater.app"
rm -rf "$ROOT/dist" && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

for arch in arm64 x86_64; do
  swiftc -O -target $arch-apple-macos$MINOS -o "$ROOT/dist/cw-$arch" "$ROOT/CheckerWater.swift"
done
lipo -create -output "$APP/Contents/MacOS/CheckerWater" "$ROOT/dist/cw-arm64" "$ROOT/dist/cw-x86_64"
rm "$ROOT/dist"/cw-*
rsync -a --exclude '.DS_Store' "$ROOT/web" "$APP/Contents/Resources/"

cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>local.checker-water</string>
  <key>CFBundleName</key><string>Checker Water</string>
  <key>CFBundleExecutable</key><string>CheckerWater</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>$MINOS</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PL
codesign --force --deep -s - "$APP"   # ad-hoc signature (required to run on Apple silicon)

cp "$ROOT/packaging/Install.command" "$ROOT/packaging/Uninstall.command" "$ROOT/packaging/README.txt" "$OUT/"
chmod +x "$OUT"/*.command
(cd "$ROOT/dist" && ditto -c -k --keepParent CheckerWater "CheckerWater-$VERSION.zip")
echo "built $ROOT/dist/CheckerWater-$VERSION.zip ($(du -h "$ROOT/dist/CheckerWater-$VERSION.zip" | cut -f1))"
