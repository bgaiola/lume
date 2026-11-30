#!/bin/bash
# Sign the verified 0.3.0 pilot with a Developer ID held on this Mac.
# The only file sent to Apple is the signed disk image.
set -eo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ "$(uname -s)" == Darwin ]] || fail "Abra este arquivo no Mac que tem o certificado."
case "${1:-}" in ''|--check) ;; *) fail "Uso: Preparar-LUME.command [--check]" ;; esac

identities=()
while IFS= read -r line; do identities+=("$line"); done < <(
  /usr/bin/security find-identity -v -p codesigning |
    /usr/bin/sed -nE 's/^[[:space:]]*[0-9]+\) ([0-9A-Fa-f]{40}) "(Developer ID Application: [^"]+)"$/\1 \2/p'
)
(( ${#identities[@]} )) || fail "Este Mac não encontrou um Developer ID Application válido com chave privada. No Acesso às Chaves, consulte Meus Certificados na conta que criou o certificado."
printf 'Certificado disponível neste Mac:\n%s\n' "${identities[@]}"
[[ "${1:-}" != --check ]] || exit 0
choice=1
if (( ${#identities[@]} > 1 )); then
  for ((i=0; i<${#identities[@]}; i++)); do printf '%d) %s\n' "$((i+1))" "${identities[i]#* }"; done
  read -r -p 'Número do certificado do LUME: ' choice
  [[ "$choice" =~ ^[1-9][0-9]?$ ]] && (( choice <= ${#identities[@]} )) || fail "Seleção inválida."
fi
identity="${identities[choice-1]%% *}"
/usr/bin/xcrun --find notarytool >/dev/null || fail "Instale as ferramentas de linha de comando do Xcode neste Mac."
profile="${LUME_NOTARY_PROFILE:-LUME}"
if ! /usr/bin/xcrun notarytool history --keychain-profile "$profile" >/dev/null 2>&1; then
  printf '%s\n' "Autorize a notarização diretamente na ferramenta da Apple. Use uma senha específica de app da sua conta Apple ou uma chave do App Store Connect."
  /usr/bin/xcrun notarytool store-credentials "$profile"
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/lume-piloto.XXXXXXXX")
mount="$work/mount"
cleanup() {
  if /sbin/mount | /usr/bin/grep -Fq " on $mount ("; then
    /usr/bin/hdiutil detach "$mount" >/dev/null || return
  fi
  /bin/rm -rf "$work"
}
trap cleanup EXIT
/bin/mkdir "$mount" "$work/layout"
get() {
  /usr/bin/curl --proto '=https' --proto-redir '=https' -fsSL --max-time 120 "$1" -o "$2"
  local actual
  actual=$(/usr/bin/shasum -a 256 "$2")
  [[ "${actual%% *}" == "$3" ]] || fail "O arquivo recebido não corresponde à versão verificada do LUME."
}
get https://github.com/bgaiola/lume/releases/download/desktop-v0.3.0/Lume_0.3.0_aarch64.dmg \
  "$work/original.dmg" 318c9f1d03bcec0f0dfd3c8bcdb3f4d976a316bdee8c3b68f50095a28bf5408b
get https://raw.githubusercontent.com/bgaiola/lume/241fc0418a5a585d5e064f2a99182df6b1b50003/apps/desktop/src-tauri/entitlements.plist \
  "$work/entitlements.plist" b74b7799b3eff6b9da0446a20085ef8263896d263d64f77b7de855d46a627f1d

/usr/bin/hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$work/original.dmg" >/dev/null
app="$work/layout/Lume.app"
/usr/bin/ditto "$mount/Lume.app" "$app"
/usr/bin/hdiutil detach "$mount" >/dev/null
info="$app/Contents/Info.plist"
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$info")" == app.lume.desktop ]] || fail "Identificador inesperado."
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$info")" == 0.3.0 ]] || fail "Versão inesperada."
exe=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$info")
/usr/bin/lipo "$app/Contents/MacOS/$exe" -verify_arch arm64
/usr/bin/codesign --force --sign "$identity" --timestamp --options runtime --entitlements "$work/entitlements.plist" "$app"
/usr/bin/codesign --verify --deep --strict "$app"
/bin/ln -s /Applications "$work/layout/Applications"
dmg="$work/Lume_0.3.0_aarch64.dmg"
/usr/bin/hdiutil create -volname Lume -format UDZO -srcfolder "$work/layout" "$dmg" >/dev/null
/usr/bin/codesign --sign "$identity" --timestamp "$dmg"
printf '%s\n' "Aguardando a validação da Apple."
/usr/bin/xcrun notarytool submit "$dmg" --keychain-profile "$profile" --wait --timeout 30m --output-format plist > "$work/notary.plist"
status=$(/usr/libexec/PlistBuddy -c 'Print status' "$work/notary.plist")
[[ "$status" == Accepted ]] || fail "A Apple respondeu: $status. O instalador ficou retido."
/usr/bin/xcrun stapler staple "$dmg"
/usr/bin/xcrun stapler validate "$dmg"
/usr/sbin/spctl --assess --type open --context context:primary-signature "$dmg"
/usr/bin/hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg" >/dev/null
/usr/bin/codesign --verify --deep --strict "$mount/Lume.app"
/usr/sbin/spctl --assess --type execute "$mount/Lume.app"
/usr/bin/hdiutil detach "$mount" >/dev/null

/bin/mkdir -p "$HOME/Downloads"
out=$(mktemp -d "$HOME/Downloads/LUME-Antonio.XXXXXXXX")
/bin/cp "$dmg" "$out/"
printf 'Instalador assinado e aprovado pela Apple:\n%s\n' "$out/${dmg##*/}"
/usr/bin/open -R "$out/${dmg##*/}"
