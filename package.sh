#!/bin/zsh
# Builds the release: dist/DropNSprig.app (universal, Apple silicon and Intel), then
#   dist/DropNSprig.dmg  the download: the app, an Applications shortcut and a short read-me
#   dist/DropNSprig.zip  the app alone, which install.sh fetches
# Usage: ./package.sh 2.0
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
VERSION="${1:-2.0}"
MINOS=26.0
ID=io.github.jclarkfolklore.dropnsprig
DIST="$ROOT/dist"
APP="$DIST/DropNSprig.app"
rm -rf "$DIST" && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

for arch in arm64 x86_64; do
  swiftc -O -target $arch-apple-macos$MINOS -o "$DIST/cw-$arch" "$ROOT/DropNSprig.swift"
done
lipo -create -output "$APP/Contents/MacOS/DropNSprig" "$DIST/cw-arm64" "$DIST/cw-x86_64"
rm "$DIST"/cw-*
rsync -a --exclude '.DS_Store' "$ROOT/web" "$APP/Contents/Resources/"
cp "$ROOT/packaging/AppIcon.icns" "$ROOT/packaging/DropNSprig.heic" "$APP/Contents/Resources/"

cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>CFBundleName</key><string>DropNSprig</string>
  <key>CFBundleDisplayName</key><string>DropNSprig</string>
  <key>CFBundleExecutable</key><string>DropNSprig</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>$MINOS</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.entertainment</string>
  <key>LSUIElement</key><true/>
  <key>NSHumanReadableCopyright</key><string>DropNSprig by Key Clark</string>
</dict></plist>
PL
codesign --force --deep -s - "$APP"   # ad-hoc signature (required to run on Apple silicon)

(cd "$DIST" && ditto -c -k --keepParent "DropNSprig.app" DropNSprig.zip)

STAGE="$DIST/dmg"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/DropNSprig.app"
ln -s /Applications "$STAGE/Applications"
cp "$ROOT/packaging/Read Me First.txt" "$STAGE/"
hdiutil create -quiet -volname "DropNSprig" -srcfolder "$STAGE" -ov -format UDZO "$DIST/DropNSprig.dmg"
rm -rf "$STAGE"
echo "built $VERSION: $(du -h "$DIST/DropNSprig.dmg" | cut -f1) dmg, $(du -h "$DIST/DropNSprig.zip" | cut -f1) zip"
