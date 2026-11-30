#!/usr/bin/env bash
# Build the Linux X11 customer with Chromium, which supplies WebRTC independently of WebKitGTK.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
version=$(node -p "require('$here/package.json').version")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
out="${LUME_LINUX_OUTPUT:-$root/apps/desktop/src-tauri/target/release/bundle/deb}"
stage="$work/stage"
app="$stage/opt/lume"
mkdir -p "$app" "$out" "$stage/DEBIAN" "$stage/usr/share/applications"
runtime="${LUME_ELECTRON_ARCHIVE:-$work/electron.zip}"
if [[ ! -f "$runtime" ]]; then
  curl -fsSL --retry 2 https://github.com/electron/electron/releases/download/v45.5.0/electron-v45.5.0-linux-x64.zip -o "$runtime"
fi
printf '%s  %s\n' 36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142 "$runtime" | sha256sum --check --status
unzip -q "$runtime" -d "$app"
mv "$app/electron" "$app/lume"
chmod 4755 "$app/chrome-sandbox"
ui="$app/resources/app"
mkdir -p "$ui"
cp "$here"/{main.cjs,preload.cjs,package.json} "$ui/"
cp "$root/apps/desktop/src-tauri/icons/128x128.png" "$app/icon.png"
if [[ -z "${LUME_LINUX_HELPER:-}" ]]; then
  cargo build --manifest-path "$root/apps/desktop/src-tauri/Cargo.toml" --locked --release --bin lume-window-helper --features linux-helper
fi
install -m 755 "${LUME_LINUX_HELPER:-$root/apps/desktop/src-tauri/target/release/lume-window-helper}" "$ui/lume-window-helper"
cp -R "$root/apps/web/dist" "$ui/web"
test -s "$ui/web/support/index.html"
if [[ "${LUME_LOCAL_BUILD:-0}" == '1' ]]; then
  echo '["http://localhost:3000","http://localhost:3001","ws://localhost:3001"]' > "$ui/origins.json"
else
  echo '["https://api.lumeapp.es","https://signaling.lumeapp.es","wss://signaling.lumeapp.es"]' > "$ui/origins.json"
fi
cat > "$stage/DEBIAN/control" <<EOF
Package: lume-desktop
Version: $version
Architecture: amd64
Maintainer: Lume <soporte@lumeapp.es>
Depends: libgtk-3-0, libnss3, libxss1, libatspi2.0-0, libgbm1, libasound2t64 | libasound2, libxdo3, libxcb1, libpipewire-0.3-0, libegl1, libwebkit2gtk-4.1-0
Description: Lume attended remote support for Linux X11
EOF
cat > "$stage/usr/share/applications/lume.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Lume
Exec=/opt/lume/lume
Icon=/opt/lume/icon.png
Categories=Network;RemoteAccess;
Terminal=false
EOF
dpkg-deb -Zgzip -z4 --root-owner-group --build "$stage" "$out/Lume_${version}_amd64.deb"
