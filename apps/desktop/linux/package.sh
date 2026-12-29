#!/usr/bin/env bash
# Builds the customer application for Linux: Chromium, which brings its own WebRTC, with the page and the
# helper inside. The page has to be built before, with `pnpm -w desktop:web`.
#
#   LUME_LINUX_OUTPUT      where to leave the .deb
#   LUME_ELECTRON_ARCHIVE  the archive of Electron, when it was already downloaded
#   LUME_LINUX_HELPER      the helper, when it was already built
#   LUME_LOCAL_BUILD=1     to talk to the servers of this computer
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
rust="$root/apps/desktop/src-tauri"
page="$root/apps/web/dist/support"
electron=45.8.2
checksum=fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3
version=$(sed -n '/^\[workspace\.package\]/,/^version/s/^version = "\([0-9.]*\)"$/\1/p' "$rust/Cargo.toml")
test -n "$version"
test -s "$page/index.html"

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
out="${LUME_LINUX_OUTPUT:-$rust/target/release/bundle/deb}"
stage="$work/stage"
app="$stage/opt/lume"
code="$work/code"
mkdir -p "$out" "$app" "$code/web" "$stage/DEBIAN" "$stage/usr/share"/{applications,doc/lume-desktop}

archive="${LUME_ELECTRON_ARCHIVE:-$work/electron.zip}"
if [[ ! -f "$archive" ]]; then
  curl --proto '=https' --fail --silent --show-error --location --retry 2 --output "$archive" \
    "https://github.com/electron/electron/releases/download/v$electron/electron-v$electron-linux-x64.zip"
fi
echo "$checksum  $archive" | sha256sum --check --status
unzip -q "$archive" -d "$app"
rm "$app/resources/default_app.asar"
mv "$app/electron" "$app/lume"
mv "$app/LICENSE" "$app/LICENSE.electron.txt"
chmod 4755 "$app/chrome-sandbox"
cp "$rust/icons/128x128.png" "$app/icon.png"

helper="${LUME_LINUX_HELPER:-}"
if [[ -z "$helper" ]]; then
  # Without libraries of the system, so it runs on any distribution.
  target=x86_64-unknown-linux-musl
  cargo build --manifest-path "$rust/Cargo.toml" --locked --release --package lume-window-helper --target "$target"
  helper="${CARGO_TARGET_DIR:-$rust/target}/$target/release/lume-window-helper"
fi
install -m 755 "$helper" "$app/resources/lume-window-helper"

cp "$here"/{main,helper,preload}.cjs "$here/package.json" "$code/"
cp -R "$page" "$code/web/support"
find "$code/web" -name '*.map' -delete
if [[ "${LUME_LOCAL_BUILD:-0}" == '1' ]]; then
  echo '["http://localhost:3000","http://localhost:3001","ws://localhost:3001"]' > "$code/origins.json"
else
  echo '["https://api.lumeapp.es","https://signaling.lumeapp.es","wss://signaling.lumeapp.es"]' > "$code/origins.json"
fi
node "$here/pack.mjs" "$code" "$app" "$version"

cat > "$stage/DEBIAN/control" <<CONTROL
Package: lume-desktop
Version: $version
Architecture: amd64
Section: net
Priority: optional
Installed-Size: $(du -sk "$stage/opt" | cut -f1)
Maintainer: Ardis Software, S.L. <soporte@lumeapp.es>
Homepage: https://lumeapp.es
Depends: libasound2t64 | libasound2, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatspi2.0-0t64 | libatspi2.0-0, libcups2t64 | libcups2, libdbus-1-3, libexpat1, libgbm1, libgtk-3-0t64 | libgtk-3-0, libnspr4, libnss3, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2, xdg-utils
Recommends: desktop-file-utils, libpulse0
Description: Soporte remoto con Lume
 Muestra la pantalla o una ventana al técnico que te atiende y, si se lo
 permites, deja que maneje el ratón y el teclado. Necesita una sesión X11.
CONTROL
cat > "$stage/usr/share/applications/lume.desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=Lume
Comment=Soporte remoto
Exec=/opt/lume/lume %u
Icon=/opt/lume/icon.png
Categories=Network;RemoteAccess;
MimeType=x-scheme-handler/lume;
StartupWMClass=Lume
Terminal=false
ENTRY
cat > "$stage/usr/share/doc/lume-desktop/copyright" <<COPYRIGHT
Lume. © 2026 Ardis Software, S.L.

Includes Electron and Chromium. Their licenses are in /opt/lume.
COPYRIGHT
chmod -R go+rX,go-w "$stage"
dpkg-deb -Zxz --root-owner-group --build "$stage" "$out/Lume_${version}_amd64.deb"
