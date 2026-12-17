#!/bin/zsh
# Installs the latest DropNSprig release and opens it. Run it with:
#   curl -fsSL https://raw.githubusercontent.com/jclarkfolklore/DropNSprig/main/install.sh | zsh
set -euo pipefail
REPO=jclarkfolklore/DropNSprig
if [[ "$(sw_vers -productVersion | cut -d. -f1)" -lt 26 ]]; then
  echo "DropNSprig needs macOS 26 or later (it draws with WebGPU)."; exit 1
fi
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echo "Downloading DropNSprig…"
curl -fL --progress-bar -o "$TMP/app.zip" "https://github.com/$REPO/releases/latest/download/DropNSprig.zip"
ditto -x -k "$TMP/app.zip" "$TMP"
DEST=/Applications; [[ -w "$DEST" ]] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
# Stop any older copy, including the early launch agent, which kept restarting it.
launchctl bootout "gui/$(id -u)/local.checker-water" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/local.checker-water.plist"
for id in io.github.jclarkfolklore.dropnsprig io.github.jclarkfolklore.checker-water; do
  osascript -e "quit app id \"$id\"" 2>/dev/null || true
done
sleep 1
rm -rf "$DEST/DropNSprig.app" "/Applications/Checker Water.app" "$HOME/Applications/Checker Water.app" "$HOME/Applications/CheckerWater.app"
ditto "$TMP/DropNSprig.app" "$DEST/DropNSprig.app"
xattr -dr com.apple.quarantine "$DEST/DropNSprig.app" 2>/dev/null || true
open "$DEST/DropNSprig.app"
echo "DropNSprig is installed in $DEST and running. Its controls are under the droplet in the menu bar."
