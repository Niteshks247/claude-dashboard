#!/bin/sh
# First-time setup on a Mac: checks what is needed, then installs the dashboard server and the floating bar
# so both start at login. Safe to run again (after pulling new code, or after changing Node versions).
# Remove everything with: ./setup.sh remove   (your notes and pins in ~/.claude-dashboard/state.json are kept)
cd "$(dirname "$0")" || exit 1
PORT=4777

if [ "$1" = "remove" ]; then
  ./install-bar.sh remove
  ./install-login-item.sh remove
  exit 0
fi

[ "$(uname)" = "Darwin" ] || { echo "This only runs on macOS." >&2; exit 1; }

# Node 22 or newer: the one on PATH if it is new enough, else the newest one nvm or Homebrew has.
major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null; }
NODE=""
for n in "$(command -v node)" $(ls -d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -t v -k 2 -n -r) \
  /opt/homebrew/bin/node /usr/local/bin/node; do
  [ -x "$n" ] && [ "$(major "$n")" -ge 22 ] 2>/dev/null && { NODE="$n"; break; }
done
if [ -z "$NODE" ]; then
  echo "Node 22 or newer is required. Install it, then run this again:" >&2
  echo "  brew install node        (or: nvm install 22)" >&2
  exit 1
fi
echo "Using Node $("$NODE" -v) at $NODE"
# The install scripts take the first node on PATH.
PATH="$(dirname "$NODE"):$PATH"; export PATH

[ -d /Applications/Claude.app ] || echo "Note: Claude is not in /Applications. The board will be empty until the Claude desktop app is installed."

./install-login-item.sh || exit 1
i=0
while [ $i -lt 50 ] && ! curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$PORT/"; do sleep 0.2; i=$((i + 1)); done
if [ $i -eq 50 ]; then
  echo "The server did not start. See $HOME/.claude-dashboard/server.log" >&2
  exit 1
fi

# The bar is built here from source, which needs Apple's command line tools.
if xcode-select -p >/dev/null 2>&1; then
  ./install-bar.sh || echo "The floating bar could not be built. The board still works." >&2
else
  echo "Floating bar skipped: Apple's command line tools are missing."
  echo "  Run: xcode-select --install    then run ./setup.sh again."
fi

echo
echo "Done. The board is at http://127.0.0.1:$PORT"
echo "The first click on a chat makes macOS ask to let the dashboard control Claude: choose Allow."
open "http://127.0.0.1:$PORT"
