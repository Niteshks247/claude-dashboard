#!/bin/sh
# Starts the dashboard server (if it is not already running) and opens it as its own small window.
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-4777}"
NODE="$(command -v node || ls "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)"
[ -x "$NODE" ] || { echo "Node 22 or newer is required" >&2; exit 1; }
URL="http://127.0.0.1:$PORT"

if ! curl -s -o /dev/null --max-time 1 "$URL/"; then
  mkdir -p "$HOME/.claude-dashboard"
  PORT="$PORT" nohup "$NODE" server.js >> "$HOME/.claude-dashboard/server.log" 2>&1 &
  i=0
  while [ $i -lt 30 ] && ! curl -s -o /dev/null --max-time 1 "$URL/"; do sleep 0.1; i=$((i + 1)); done
fi

if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL" --window-size=1120,860
else
  open "$URL"
fi
