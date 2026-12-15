#!/bin/zsh
# Installs Checker Water as your live wallpaper. It starts now and at every login.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
LABEL=local.checker-water
DEST="$HOME/Applications/CheckerWater.app"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/CheckerWater.log"

if [[ "$(sw_vers -productVersion | cut -d. -f1)" -lt 26 ]]; then
  echo "Checker Water needs macOS 26 or later (it draws with WebGPU)."; exit 1
fi
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
mkdir -p "$HOME/Applications" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
rm -rf "$DEST" && ditto "$HERE/CheckerWater.app" "$DEST"
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true   # it came from a download, not the App Store

cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$DEST/Contents/MacOS/CheckerWater</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardErrorPath</key><string>$LOG</string>
  <key>StandardOutPath</key><string>$LOG</string>
</dict></plist>
PL
: > "$LOG"
launchctl enable "gui/$(id -u)/$LABEL"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Checker Water is installed and running. To remove it, run Uninstall.command."
