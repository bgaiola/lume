#!/bin/bash
set -euo pipefail
app=/Applications/Lume.app
disk="$HOME/Downloads/Lume_0.3.4-r2_aarch64.dmg"
mountdir="$RUNNER_TEMP/lume-test-volume"
test ! -e "$app" && test ! -e "$disk"
mkdir "$mountdir"
mkdir -p "$HOME/Downloads"
url=https://github.com/bgaiola/lume/releases/download/macos-arm64-v0.3.4-r2/Lume_0.3.4-r2_aarch64.dmg
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --no-first-run --no-default-browser-check --user-data-dir="$RUNNER_TEMP/browser-test-profile" "$url" >"$RUNNER_TEMP/browser-log" 2>&1 &
for i in {1..60}; do [[ -f "$disk" ]] && break; sleep 1; done
echo "b7e077de8eed807b525e073013066e14c1e92da9de5dd9b7f835896c4e9927a9  $disk" | shasum -a 256 -c -
echo "Browser DMG download mark:"
xattr -p com.apple.quarantine "$disk"
xcrun stapler validate "$disk"
hdiutil attach -nobrowse -readonly -mountpoint "$mountdir" "$disk"
trap 'hdiutil detach "$mountdir"' EXIT
# FileManager is the Mac high-level copy API. The browser's mark remains intact.
swift - "$mountdir/Lume.app" "$app" <<'SWIFT'
import Foundation
try FileManager.default.copyItem(atPath: CommandLine.arguments[1], toPath: CommandLine.arguments[2])
SWIFT
echo "App download mark:"
xattr -p com.apple.quarantine "$app" || true
codesign --verify --deep --strict "$app"
open -n "$app" >"$RUNNER_TEMP/open-result" 2>&1 &
sleep 8
screencapture -x "$RUNNER_TEMP/first.png"
swift scripts/macos/accept-browser-open.swift "$RUNNER_TEMP/first.png"
sleep 5
swift scripts/macos/verify-customer-window.swift
