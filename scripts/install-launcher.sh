#!/bin/bash
# Creates ~/Applications/CTT.AY.app: a normal double-click app (put it in the Dock) that runs scripts/launch.sh.
# Safe to re-run (e.g. after upgrading Node or moving the project).
#   scripts/install-launcher.sh              # install the app
#   scripts/install-launcher.sh --login      # also start the server automatically at login (launchd)
#   scripts/install-launcher.sh --no-login   # remove that login item again

set -eu
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# The folder whose server the app starts: this one, unless CTT_APP_DIR names another (the live folder).
APP_DIR="${CTT_APP_DIR:-$(dirname "$SCRIPT_DIR")}"
NODE_BIN="$(command -v node)"
LAUNCH="$APP_DIR/scripts/launch.sh"
PORT="$(grep -E '^PORT=' "$APP_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"' | tr -d "'" | tr -d '[:space:]')"
URL="http://localhost:${PORT:-5001}/"
APP="$HOME/Applications/CTT.AY.app"
PLIST="$HOME/Library/LaunchAgents/nl.cttay.server.plist"

# Pin this machine's node path into the launcher (launch.sh ships with a placeholder).
sed -i '' "s|^NODE_BIN=\"\${NODE_BIN:-.*}\"\$|NODE_BIN=\"\${NODE_BIN:-$NODE_BIN}\"|" "$LAUNCH"
chmod +x "$LAUNCH"

if [ "${1:-}" = "--no-login" ]; then
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Login item removed."
  exit 0
fi

mkdir -p "$HOME/Applications"
rm -rf "$APP"
# The app starts the server, then opens it as an app window. The window helper is copied into the app, so
# it does not depend on what the started folder has checked out.
OPENER="$APP/Contents/Resources/open-app-window.sh"
# `cttay://start` (the page's "Start service" button, shown when the server is down) starts the server only:
# the page that asked is already open, so no second window.
osacompile -o "$APP" \
  -e "on run" \
  -e "do shell script \"(NO_OPEN=1 '$LAUNCH' && '$OPENER' '$URL') >/dev/null 2>&1 &\"" \
  -e "end run" \
  -e "on open location theURL" \
  -e "do shell script \"(NO_OPEN=1 '$LAUNCH') >/dev/null 2>&1 &\"" \
  -e "end open location"
cp "$SCRIPT_DIR/open-app-window.sh" "$OPENER"
PB=/usr/libexec/PlistBuddy
"$PB" -c 'Delete :CFBundleURLTypes' "$APP/Contents/Info.plist" 2>/dev/null || true
"$PB" -c 'Add :CFBundleURLTypes array' \
      -c 'Add :CFBundleURLTypes:0 dict' \
      -c 'Add :CFBundleURLTypes:0:CFBundleURLName string nl.cttay.start' \
      -c 'Add :CFBundleURLTypes:0:CFBundleURLSchemes array' \
      -c 'Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string cttay' "$APP/Contents/Info.plist"
"$SCRIPT_DIR/set-app-icon.sh" "$APP" "$SCRIPT_DIR/../assets/launcher-icons/live.icns" # also signs the app
echo "Installed $APP — double-click it, or drag it to the Dock."

if [ "${1:-}" = "--login" ]; then
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>nl.cttay.server</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>-c</string><string>NO_OPEN=1 '$LAUNCH'</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "The server will now start at every login (without opening a window)."
fi
