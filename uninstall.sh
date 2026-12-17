#!/bin/zsh
# Removes Checker Water completely: the app, the 1.x launch agent, its settings and log.
# (The menu-bar droplet's "Uninstall Checker Water…" does the same.)
osascript -e 'quit app id "io.github.jclarkfolklore.checker-water"' 2>/dev/null || true
launchctl bootout "gui/$(id -u)/local.checker-water" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/local.checker-water.plist"
rm -rf "/Applications/Checker Water.app" "$HOME/Applications/Checker Water.app" "$HOME/Applications/CheckerWater.app"
defaults delete io.github.jclarkfolklore.checker-water 2>/dev/null || true
rm -f "$HOME/Library/Logs/CheckerWater.log"
echo "Checker Water is removed. Your normal desktop picture shows again."
