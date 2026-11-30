#!/bin/bash
# Opens an address as an app window (no tabs or sidebar):  open-app-window.sh <url>
# 1. the installed Brave / Chrome web app for exactly that address, if there is one (its own Dock icon and
#    window size); 2. else a Brave / Chrome "app" window; 3. else the default browser.
URL="$1"
for app in "$HOME/Applications/Brave Browser Apps.localized"/*.app "$HOME/Applications/Chrome Apps.localized"/*.app; do
  [ -d "$app" ] || continue
  [ "$(plutil -extract CrAppModeShortcutURL raw "$app/Contents/Info.plist" 2>/dev/null)" = "$URL" ] && exec /usr/bin/open "$app"
done
for browser in "Brave Browser" "Google Chrome"; do
  [ -d "/Applications/$browser.app" ] && exec /usr/bin/open -na "$browser" --args --app="$URL"
done
exec /usr/bin/open "$URL"
