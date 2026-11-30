#!/bin/bash
# The development server in a Terminal window (opened by the "CTT.AY Dev" app, see launch-dev.sh).
cd "$(dirname "$0")/.." || exit 1
if ! command -v npm >/dev/null 2>&1; then
  NODE_DIR="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1)"
  export PATH="$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:$PATH"
fi
printf '\033]0;CTT.AY development server\007'
echo "CTT.AY development server. To stop it: press Ctrl+C, or close this window."
exec npm run dev
