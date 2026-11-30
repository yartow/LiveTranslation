#!/bin/bash
# What the "CTT.AY Dev" app runs: starts the development server in a Terminal window if it isn't running,
# then opens its page. The window is how you see its messages and stop it. The live app uses launch.sh.
set -u
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-$(grep -E '^PORT=' "$APP_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"' | tr -d "'" | tr -d '[:space:]')}"
PORT="${PORT:-5002}"

fail() { osascript -e "display alert \"CTT.AY Dev\" message \"$1\""; exit 1; }
is_up() { /usr/bin/nc -z localhost "$PORT" >/dev/null 2>&1; }

if ! is_up; then
  /usr/bin/open -a Terminal "$APP_DIR/scripts/dev-server.command" || fail "Terminal could not be opened."
  for _ in $(seq 1 300); do is_up && break; sleep 0.2; done
  is_up || fail "The development server did not start. See its Terminal window."
fi

[ -n "${NO_OPEN:-}" ] || "$APP_DIR/scripts/open-app-window.sh" "http://localhost:$PORT/"
