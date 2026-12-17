#!/bin/zsh
# Installs the latest Checker Water release and opens it. Run it with:
#   curl -fsSL https://raw.githubusercontent.com/jclarkfolklore/checker-water/main/install.sh | zsh
set -euo pipefail
REPO=jclarkfolklore/checker-water
if [[ "$(sw_vers -productVersion | cut -d. -f1)" -lt 26 ]]; then
  echo "Checker Water needs macOS 26 or later (it draws with WebGPU)."; exit 1
fi
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echo "Downloading Checker Water…"
curl -fL --progress-bar -o "$TMP/cw.zip" "https://github.com/$REPO/releases/latest/download/CheckerWater.zip"
ditto -x -k "$TMP/cw.zip" "$TMP"
DEST=/Applications; [[ -w "$DEST" ]] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
# Stop an older copy, including the 1.x launch agent, which kept restarting it.
launchctl bootout "gui/$(id -u)/local.checker-water" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/local.checker-water.plist"
osascript -e 'quit app id "io.github.jclarkfolklore.checker-water"' 2>/dev/null || true
rm -rf "$DEST/Checker Water.app" "$HOME/Applications/CheckerWater.app"
ditto "$TMP/Checker Water.app" "$DEST/Checker Water.app"
xattr -dr com.apple.quarantine "$DEST/Checker Water.app" 2>/dev/null || true
open "$DEST/Checker Water.app"
echo "Checker Water is installed in $DEST and running. Its controls are under the droplet in the menu bar."
