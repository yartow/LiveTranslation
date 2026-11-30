#!/bin/bash
# Creates ~/Applications/CTT.AY Dev.app (development, see launch-dev.sh). Run it from the development folder.
# The live app has its own installer.
set -eu
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
case "$APP_DIR" in *-live) echo "This is the live folder; run the script from the development folder." >&2; exit 1 ;; esac
APP="$HOME/Applications/CTT.AY Dev.app"

chmod +x "$APP_DIR/scripts/launch-dev.sh" "$APP_DIR/scripts/dev-server.command"
mkdir -p "$HOME/Applications"
rm -rf "$APP"
osacompile -o "$APP" -e "do shell script \"'$APP_DIR/scripts/launch-dev.sh' >/dev/null 2>&1 &\""
"$APP_DIR/scripts/set-app-icon.sh" "$APP" "$APP_DIR/assets/launcher-icons/dev.icns"
echo "Installed $APP — double-click it, or drag it to the Dock."
