#!/bin/bash
# Run in a fresh macOS desktop session to exercise a shared /Applications install.
set -euo pipefail
image=${1:?Pass the path to the release DMG}
app=/Applications/Lume.app
if [[ -e "$app" || -L "$app" || "$(id -u)" = 0 ]]; then
  echo "Use a clean Mac runner with an ordinary logged-in account." >&2
  exit 1
fi
scripts=$(cd "$(dirname "$0")" && pwd)
team='anchor apple generic and certificate leaf[subject.OU] = "2763H2PJK8" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
hdiutil verify "$image"
codesign --verify --strict -R="identifier \"app.lume.desktop.dmg\" and $team" "$image"
xcrun stapler validate "$image"
spctl --assess --type open --context context:primary-signature --verbose=2 "$image"
mount=$(mktemp -d)
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount" && rmdir "$mount"' EXIT
test "$(readlink "$mount/Applications")" = /Applications
sudo ditto "$mount/Lume.app" "$app"
sudo chown -R root:wheel "$app"
test "$(stat -f %Su "$app")" = root
codesign --verify --deep --strict -R="identifier \"app.lume.desktop\" and $team" "$app"
spctl --assess --type execute --verbose=2 "$app"
test -x "$app/Contents/MacOS/lume-desktop"
open -n "$app"
# WKWebView can take several seconds to render the customer entry on a new account.
swift "$scripts/verify-customer-window.swift" || { sleep 5; swift "$scripts/verify-customer-window.swift"; }
