#!/bin/bash
# One-click launcher for CTT.AY: starts the production server if it isn't running, then opens the page.
# Used by the "CTT.AY" app that scripts/install-launcher.sh creates; also fine to run by hand.
# The node path is filled in by the installer (NODE_BIN), so no shell profile / nvm is needed.

set -u
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="${NODE_BIN:-/Users/andrewyong/.nvm/versions/node/v24.14.1/bin/node}"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node || true)"
[ -x "$NODE_BIN" ] || { osascript -e 'display alert "CTT.AY" message "Node.js was not found. Re-run scripts/install-launcher.sh."'; exit 1; }
export PATH="$(dirname "$NODE_BIN"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"

cd "$APP_DIR" || exit 1
mkdir -p data
LOG="$APP_DIR/data/launcher.log"

# Port: the environment's PORT, else .env's (PORT=...), else 5001 — the same order server/index.ts ends up with
# (node's --env-file never overrides a variable that is already set). A restart from the Settings page passes
# the running server's PORT through the environment, so the new server comes up where the old one was.
PORT="${PORT:-$(grep -E '^PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"' | tr -d "'" | tr -d '[:space:]')}"
PORT="${PORT:-5001}"
URL="http://localhost:$PORT/"

is_up() { /usr/bin/nc -z 127.0.0.1 "$PORT" >/dev/null 2>&1; }

# A frozen server still holds the port, so it would be opened as if it were fine. Only a request that times out
# counts (curl exit 28), and only this app's own server is ever killed, after asking.
if [ -z "${NO_OPEN:-}" ] && is_up; then
  # Probe twice, 10 s each, so a machine that is merely busy is not taken for a frozen server.
  /usr/bin/curl -s -o /dev/null --max-time 10 "http://127.0.0.1:$PORT/api/alive?n=launcher"
  RC=$?
  if [ $RC -eq 28 ]; then
    /usr/bin/curl -s -o /dev/null --max-time 10 "http://127.0.0.1:$PORT/api/alive?n=launcher"
    RC=$?
  fi
  if [ $RC -eq 28 ]; then
    PID="$(/usr/sbin/lsof -ti "tcp:$PORT" -sTCP:LISTEN | head -1)"
    if [ -n "$PID" ] && ps -o command= -p "$PID" | grep -q 'dist/index\.js'; then
      osascript -e 'display dialog "The CTT.AY server is not responding (it may only be busy). If a recording is running, it will be lost. Force quit it and start a new one?" with title "CTT.AY" buttons {"Cancel", "Force quit"} default button "Cancel" cancel button "Cancel" with icon caution' >/dev/null 2>&1 || exit 0
      echo "launcher: force quit unresponsive server (pid $PID)" >>"$LOG"
      # The MLX worker is a child of the server and would otherwise outlive it, holding the model in memory.
      CHILDREN="$(/usr/bin/pgrep -P "$PID" 2>/dev/null || true)"
      # SIGTERM first so the server can shut the worker down itself; SIGKILL only if it does not react.
      kill -TERM "$PID" 2>/dev/null
      for _ in $(seq 1 15); do is_up || break; sleep 0.2; done
      is_up && kill -9 "$PID" 2>/dev/null
      for _ in $(seq 1 50); do is_up || break; sleep 0.2; done
      for C in $CHILDREN; do kill -9 "$C" 2>/dev/null; done
    fi
  fi
fi

if ! is_up; then
  # Build once, and again only when the source is newer than the build.
  if [ ! -f dist/index.js ] || [ -n "$(find client/src server shared package.json vite.config.ts -newer dist/index.js -type f 2>/dev/null | head -1)" ]; then
    "$(dirname "$NODE_BIN")/npm" run build >>"$LOG" 2>&1 \
      || { osascript -e 'display alert "CTT.AY" message "The build failed. See data/launcher.log."'; exit 1; }
  fi
  # --env-file makes node exit when the file is missing, so it is only passed when there is one.
  ENV_FLAG=""; [ -f .env ] && ENV_FLAG="--env-file=.env"
  NODE_ENV=production PORT="$PORT" nohup "$NODE_BIN" $ENV_FLAG dist/index.js >>"$LOG" 2>&1 &
  disown
  # Wait until it answers (max ~30 s), polling fast so a normal start feels instant.
  for _ in $(seq 1 150); do is_up && break; sleep 0.2; done
  is_up || { osascript -e 'display alert "CTT.AY" message "The server did not start. See data/launcher.log."'; exit 1; }
fi

[ -n "${NO_OPEN:-}" ] || open "$URL"
