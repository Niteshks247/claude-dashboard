#!/bin/sh
# Builds the floating bar (a small native panel that stays on top of every window, fullscreen ones included)
# and starts it at login. It shows the dashboard's /bar page, so the dashboard server must be running
# (./install-login-item.sh). Needs Apple's command line tools (swiftc). Remove with: ./install-bar.sh remove
# The bar is one plain executable, not an .app: its Info.plist (the id its settings are kept under, and leave
# to load the local http page) is linked into the binary itself.
cd "$(dirname "$0")" || exit 1
LABEL="com.claude-dashboard.bar"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
TARGET="gui/$(id -u)"
BIN="$HOME/.claude-dashboard/claude-bar"
OLD_APP="$HOME/.claude-dashboard/ClaudeBar.app" # what earlier versions installed

launchctl bootout "$TARGET/$LABEL" 2>/dev/null
pkill -f "$OLD_APP/Contents/MacOS/ClaudeBar" 2>/dev/null
pkill -x claude-bar 2>/dev/null
rm -rf "$OLD_APP"
if [ "$1" = "remove" ]; then rm -f "$PLIST" "$BIN"; echo "Floating bar removed"; exit 0; fi

command -v swiftc >/dev/null || { echo "swiftc is required: xcode-select --install" >&2; exit 1; }
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/.claude-dashboard"
INFO="$(mktemp)" || exit 1
trap 'rm -f "$INFO"' EXIT
cat > "$INFO" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$LABEL</string>
  <key>CFBundleName</key><string>ClaudeBar</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSUIElement</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
swiftc -O -swift-version 5 -o "$BIN" bar/ClaudeBar.swift \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$INFO" || exit 1
codesign --force --sign - "$BIN" || exit 1
# Started at login only: after "Quit floating bar" it stays closed until the next login (or run "$BIN").
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$BIN</string></array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
PLIST
launchctl bootstrap "$TARGET" "$PLIST" || exit 1
echo "Floating bar installed: $BIN"
