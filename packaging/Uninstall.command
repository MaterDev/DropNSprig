#!/bin/zsh
# Stops Checker Water and removes it.
LABEL=local.checker-water
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
rm -rf "$HOME/Applications/CheckerWater.app"
rm -f "$HOME/Library/Logs/CheckerWater.log"
echo "Checker Water is removed. Your normal desktop picture shows again."
