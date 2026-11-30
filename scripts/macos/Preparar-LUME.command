#!/bin/bash
# Sign the verified 0.3.0 pilot with a Developer ID held on this Mac.
# The only file sent to Apple is the signed disk image.
set -eo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ "$(uname -s)" == Darwin ]] || fail "Abra este arquivo no seu Mac."
case "${1:-}" in ''|--check) ;; *) fail "Uso: Preparar-LUME.command [--check]" ;; esac

read_identities() {
  local found line
  found=$(/usr/bin/security find-identity -v -p codesigning) || fail "Desbloqueie o chaveiro de início de sessão do seu Mac e abra o preparador novamente."
  identities=()
  while IFS= read -r line; do identities+=("$line"); done < <(
    /usr/bin/sed -nE 's/^[[:space:]]*[0-9]+\) ([0-9A-Fa-f]{40}) "(Developer ID Application: [^"]+)"$/\1 \2/p' <<< "$found"
  )
}
read_identities
if (( ${#identities[@]} == 0 )); then
  printf '%s\n' "Este Mac não encontrou um Developer ID Application válido com chave privada."
  [[ "${1:-}" != --check && -t 0 ]] || exit 1
  printf '%s\n' \
    "No Xcode, abra Ajustes > Apple Accounts (ou Accounts) e entre com a conta titular da sua assinatura." \
    "Selecione sua equipe paga e clique em Manage Certificates. Para criar o certificado neste Mac, clique em + e escolha Developer ID Application." \
    "Quando o certificado estiver disponível, o LUME continuará sozinho. Pode interromper com Ctrl+C e abrir de novo depois."
  if ! /usr/bin/open -b com.apple.dt.Xcode 2>/dev/null; then
    /usr/bin/open 'https://apps.apple.com/app/xcode/id497799835'
    fail "Instale o Xcode gratuito no seu Mac e abra o preparador novamente."
  fi
  deadline=$((SECONDS + 1800))
  while (( ${#identities[@]} == 0 )); do
    (( SECONDS < deadline )) || fail "O certificado ainda não apareceu. Você pode abrir o preparador novamente quando ele estiver disponível."
    /bin/sleep 3
    read_identities
  done
fi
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
  printf '%s\n' "A Apple precisa autorizar a validação dos instaladores. Se ela pedir uma senha específica de app, gere-a em https://account.apple.com/ em Início de sessão e segurança."
  team=${identities[choice-1]##*(}
  team=${team%)}
  if [[ "$team" =~ ^[A-Z0-9]{10}$ && -t 0 ]]; then
    read -r -p 'E-mail da sua conta Apple (ou Enter para usar uma chave do App Store Connect): ' apple_id
  fi
  if [[ -n "${apple_id:-}" ]]; then
    /usr/bin/xcrun notarytool store-credentials "$profile" --apple-id "$apple_id" --team-id "$team"
  else
    /usr/bin/xcrun notarytool store-credentials "$profile"
  fi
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
