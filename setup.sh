#!/bin/sh
# The one script to run on a Mac. It installs whatever is missing (Homebrew, Node, Apple's command line
# tools), installs the dashboard server and the floating bar so both start at every login, and opens the
# board in its own window. Safe to run again (after pulling new code, or after changing Node versions).
# Remove the dashboard with: ./setup.sh remove
#   (Homebrew and Node stay, and so do your notes and pins in ~/.claude-dashboard/state.json)
cd "$(dirname "$0")" || exit 1
PORT=4777

if [ "$1" = "remove" ]; then
  ./install-bar.sh remove
  ./install-login-item.sh remove
  exit 0
fi

[ "$(uname)" = "Darwin" ] || { echo "This only runs on macOS." >&2; exit 1; }

# Prints the first Node that is version 22 or newer: the one on PATH, else the newest one nvm has, else Homebrew's.
find_node() {
  for n in "$(command -v node)" $(ls -d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -t v -k 2 -n -r) \
    /opt/homebrew/bin/node /usr/local/bin/node; do
    [ -x "$n" ] && [ "$("$n" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" -ge 22 ] 2>/dev/null && { echo "$n"; return; }
  done
}
# Homebrew is not on PATH in a fresh Terminal until the shell profile is set up, so look where it installs too.
find_brew() {
  for b in "$(command -v brew)" /opt/homebrew/bin/brew /usr/local/bin/brew; do
    [ -x "$b" ] && { echo "$b"; return; }
  done
}

NODE="$(find_node)"
if [ -z "$NODE" ]; then
  BREW="$(find_brew)"
  if [ -z "$BREW" ]; then
    echo "Node 22 or newer is missing, and so is Homebrew. Installing Homebrew first."
    echo "Its installer asks for this Mac's password and needs an administrator account."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || exit 1
    BREW="$(find_brew)"
    [ -n "$BREW" ] || { echo "Homebrew was not installed. Install Node 22 or newer yourself (https://nodejs.org), then run this again." >&2; exit 1; }
  fi
  echo "Installing Node with Homebrew."
  "$BREW" install node || exit 1
  PATH="$("$BREW" --prefix)/bin:$PATH"; export PATH
  NODE="$(find_node)"
  [ -n "$NODE" ] || { echo "Node 22 or newer is still missing after the install." >&2; exit 1; }
fi
echo "Using Node $("$NODE" -v) at $NODE"
# The install scripts take the first node on PATH.
PATH="$(dirname "$NODE"):$PATH"; export PATH

# The floating bar is built here from source, which needs Apple's command line tools (Homebrew's installer
# brings them; a Mac that already had Homebrew or Node may not have them).
if ! xcode-select -p >/dev/null 2>&1; then
  echo "Installing Apple's command line tools: choose Install in the window that opens. Waiting for it to finish."
  xcode-select --install 2>/dev/null
  i=0
  while [ $i -lt 360 ] && ! xcode-select -p >/dev/null 2>&1; do sleep 5; i=$((i + 1)); done
fi

[ -d /Applications/Claude.app ] || echo "Note: Claude is not in /Applications. The board will be empty until the Claude desktop app is installed and signed in."

./install-login-item.sh || exit 1
i=0
while [ $i -lt 50 ] && ! curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$PORT/"; do sleep 0.2; i=$((i + 1)); done
if [ $i -eq 50 ]; then
  echo "The server did not start. See $HOME/.claude-dashboard/server.log" >&2
  exit 1
fi

if xcode-select -p >/dev/null 2>&1; then
  ./install-bar.sh || echo "The floating bar could not be built. The board still works." >&2
else
  echo "Floating bar skipped: Apple's command line tools were not installed. Run ./setup.sh again once they are."
fi

echo
echo "Done. The server and the bar now start at every login. The board is at http://127.0.0.1:$PORT"
echo "The first click on a chat makes macOS ask to let the dashboard control Claude: choose Allow."
# Opens the board in a window of its own (the server is already running, so this only opens the window).
./start.sh
