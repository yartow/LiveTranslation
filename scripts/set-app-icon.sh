#!/bin/bash
# Gives an app made with osacompile its own icon:  scripts/set-app-icon.sh <path.app> <icon.icns>
set -eu
APP="$1"
ICNS="$2"
cp "$ICNS" "$APP/Contents/Resources/applet.icns"
# osacompile also ships an asset catalog (the plain script icon) that takes precedence over applet.icns.
rm -f "$APP/Contents/Resources/Assets.car"
/usr/libexec/PlistBuddy -c 'Delete :CFBundleIconName' "$APP/Contents/Info.plist" 2>/dev/null || true
codesign --force --sign - "$APP" # changing the bundle broke its signature
touch "$APP"                     # makes Finder and the Dock read the icon again
