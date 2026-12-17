#!/bin/zsh
# Removes DropNSprig completely: the app, any older copy, its settings and its log.
# (The menu-bar droplet's "Uninstall DropNSprig…" does the same.)
for id in io.github.jclarkfolklore.dropnsprig io.github.jclarkfolklore.checker-water; do
  osascript -e "quit app id \"$id\"" 2>/dev/null || true
  defaults delete "$id" 2>/dev/null || true
done
launchctl bootout "gui/$(id -u)/local.checker-water" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/local.checker-water.plist"
rm -rf "/Applications/DropNSprig.app" "$HOME/Applications/DropNSprig.app" \
       "/Applications/Checker Water.app" "$HOME/Applications/Checker Water.app" "$HOME/Applications/CheckerWater.app"
rm -f "$HOME/Library/Logs/DropNSprig.log" "$HOME/Library/Logs/CheckerWater.log"
echo "DropNSprig is removed. Your normal desktop picture shows again."
