#!/bin/sh
# Starts the dashboard server at login and restarts it if it stops (a per-user LaunchAgent).
# It runs a copy of the app kept in ~/.claude-dashboard/app: a background job started at login cannot read
# ~/Documents (and similar folders) without a macOS permission prompt, which would leave it stuck.
# Run again after changing the code or Node versions. Remove with: ./install-login-item.sh remove
cd "$(dirname "$0")" || exit 1
LABEL="com.claude-dashboard.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
TARGET="gui/$(id -u)"

launchctl bootout "$TARGET/$LABEL" 2>/dev/null
APP="$HOME/.claude-dashboard/app"
if [ "$1" = "remove" ]; then rm -rf "$PLIST" "$APP"; echo "Login item removed"; exit 0; fi

NODE="$(command -v node || ls "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)"
[ -x "$NODE" ] || { echo "Node 22 or newer is required" >&2; exit 1; }
pkill -f "$PWD/server.js" 2>/dev/null; pkill -f "node server.js" 2>/dev/null
rm -rf "$APP"
mkdir -p "$HOME/Library/LaunchAgents" "$APP"
cp -R server.js sessions.js focus.js package.json public "$APP"/ || exit 1
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$APP/server.js</string></array>
  <key>WorkingDirectory</key><string>$APP</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$HOME/.claude-dashboard/server.log</string>
  <key>StandardErrorPath</key><string>$HOME/.claude-dashboard/server.log</string>
</dict></plist>
PLIST
launchctl bootstrap "$TARGET" "$PLIST" || exit 1
echo "Login item installed: $PLIST"
