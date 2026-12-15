#!/bin/zsh
# Builds CheckerWater and installs it as a login item (launch agent), then starts it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
LABEL=local.checker-water
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

swiftc -O -o "$ROOT/CheckerWater" "$ROOT/CheckerWater.swift"

cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$ROOT/CheckerWater</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardErrorPath</key><string>$ROOT/player.log</string>
  <key>StandardOutPath</key><string>$ROOT/player.log</string>
</dict>
</plist>
PL

: > "$ROOT/player.log"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl enable "gui/$(id -u)/$LABEL"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "installed $LABEL (log: $ROOT/player.log)"
