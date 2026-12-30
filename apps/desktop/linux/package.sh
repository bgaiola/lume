#!/usr/bin/env bash
# Builds the customer application for Linux: Chromium, which brings its own WebRTC, with the page and the
# helper inside, and beside it the list of what it carries. The page has to be built before, with
# `pnpm -w desktop:web`.
#
#   LUME_LINUX_OUTPUT      where to leave them
#   LUME_ELECTRON_ARCHIVE  the archive of Electron, when it was already downloaded
#   LUME_LOCAL_BUILD=1     to talk to the servers of this computer, like the page of `desktop:web --local`
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
rust="$root/apps/desktop/src-tauri"
page="$root/apps/desktop/dist"
electron=45.8.2
checksum=fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3
version=$(sed -n '/^\[workspace\.package\]/,/^version/s/^version = "\([0-9.]*\)"$/\1/p' "$rust/Cargo.toml")
# Without libraries of the system, so it runs on any distribution.
target=x86_64-unknown-linux-musl
test -n "$version"
test -s "$page/index.html"
test -s "$page/licencias.txt"

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
out=$(realpath -m "${LUME_LINUX_OUTPUT:-$rust/target/release/bundle/deb}")
stage="$work/stage"
app="$stage/opt/lume"
code="$work/code"
mkdir -p "$out" "$app" "$code" "$stage/DEBIAN" "$stage/usr/share"/{applications,doc/lume-desktop}

archive=$(realpath -m "${LUME_ELECTRON_ARCHIVE:-$work/electron.zip}")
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

cd "$rust"
rustup target add "$target"
cargo build --locked --release --package lume-window-helper --target "$target"
built="${CARGO_TARGET_DIR:-$rust/target}/$target/release"
install -m 755 "$built/lume-window-helper" "$app/resources/lume-window-helper"

cp "$here"/{main,helper,page,preload}.cjs "$here/package.json" "$code/"
cp -R "$page" "$code/web"
node "$here/pack.mjs" "$code" "$app" "$version"

cp "$page/licencias.txt" "$app/"
node "$root/scripts/desktop/native-licenses.mjs" "$app" "$target"
chromium=$(grep -aoE "Chrome/[0-9.]+ Electron/$electron" "$app/lume" | sort -u | sed -E 's|Chrome/([0-9.]+) .*|\1|')
node "$root/scripts/desktop/components.mjs" "$out/Lume_${version}_amd64.deb.cdx.json" "$target" "$electron" "$chromium"

cat > "$stage/DEBIAN/control" <<CONTROL
Package: lume-desktop
Version: $version
Architecture: amd64
Section: net
Priority: optional
Installed-Size: $(du -sk "$stage/opt" | cut -f1)
Maintainer: Ardis Software, S.L. <info@prosolid3d.com>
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
StartupWMClass=lume
Terminal=false
ENTRY
cat > "$stage/usr/share/doc/lume-desktop/copyright" <<COPYRIGHT
Lume. © 2026 Ardis Software, S.L.

The licences of what it includes by other authors are in /opt/lume: licencias.txt,
licencias-nativas.txt, LICENSE.electron.txt and LICENSES.chromium.html.
COPYRIGHT
chmod -R go+rX,go-w "$stage"
dpkg-deb -Zxz --root-owner-group --build "$stage" "$out/Lume_${version}_amd64.deb"
