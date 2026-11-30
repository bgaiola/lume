#!/bin/bash
# A fresh Mac for each synthetic download mark. CI-only: no real user data.
set -euo pipefail
app=/Applications/Lume.app
disk="$RUNNER_TEMP/Lume.dmg"
test ! -e "$app"
mountpoint=$(mktemp -d)
hdiutil attach -nobrowse -readonly -mountpoint "$mountpoint" "$disk"
trap 'hdiutil detach "$mountpoint"' EXIT
sudo ditto "$mountpoint/Lume.app" "$app"
value="$QA_FLAGS;$(printf '%x' "$(date +%s)");QATestDownloader;$(uuidgen)"
if [ "$QA_NODES" = tree ]; then
  sudo xattr -rw com.apple.quarantine "$value" "$app"
else
  find "$app/Contents" -type f -exec sudo xattr -w com.apple.quarantine "$value" '{}' \;
fi
stat -f '%A %N' "$app" "$app/Contents/MacOS/lume-desktop"
xattr -p com.apple.quarantine "$app/Contents/MacOS/lume-desktop"
codesign --verify --deep --strict "$app"
(
  set +e
  open -n "$app" >"$RUNNER_TEMP/launch-output" 2>&1
  echo "$?" >"$RUNNER_TEMP/launch-status"
) &
sleep 12
echo "LaunchServices exit: $(cat "$RUNNER_TEMP/launch-status" 2>/dev/null || echo pending)"
cat "$RUNNER_TEMP/launch-output" || true
pgrep -l -x lume-desktop || true
screencapture -x "$RUNNER_TEMP/visible.png"
swift scripts/macos/quarantine-screen.swift "$RUNNER_TEMP/visible.png"
/usr/bin/log show --last 1m --style compact --info --predicate '((process == "amfid" || process == "syspolicyd" || process == "taskgated-helper" || process == "CoreServicesUIAgent" || process == "launchservicesd" || process == "runningboardd" || process == "kernel") && (eventMessage CONTAINS[c] "lume" || eventMessage CONTAINS[c] "user consent"))' | tail -25
spctl --assess --type execute --verbose=2 "$app" || true
