#!/bin/bash
# Build the DMG from an already signed Lume.app. Private signing material is never staged.
set -euo pipefail

if [[ $# != 2 || ! -d "$1/Contents" || -e "$2" ]]; then
  echo "Usage: package-signed-app.sh Lume.app path/to/new.dmg" >&2
  exit 2
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
layout="$work/layout"
app="$layout/Lume.app"
mkdir "$layout"
ditto "$1" "$app"
# A private signing workspace may have left these directories readable only by the signer.
# The disk image root is public too. Keep the staging parent private.
chmod 0755 "$layout"
/usr/bin/find "$app" -type d -exec chmod 0755 {} +
/usr/bin/find "$app" -type f -exec chmod u+rw,go=rX {} +
codesign --verify --deep --strict "$app"
ln -s /Applications "$layout/Applications"
hdiutil create -volname Lume -fs HFS+ -format UDZO -srcfolder "$layout" "$2"
hdiutil verify "$2"
