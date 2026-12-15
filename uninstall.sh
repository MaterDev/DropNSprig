#!/bin/zsh
# Stops CheckerWater and removes its login item. The code stays.
LABEL=local.checker-water
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "removed $LABEL"
