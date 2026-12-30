#!/usr/bin/env bash
# Leaves in this Mac a certificate to sign with that nobody else knows, to try Firmar-Lume.command on a computer
# that will be thrown away: own-certificate.sh <name>
set -euo pipefail
name=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cat > "$work/request" <<EOR
[req]
distinguished_name = who
x509_extensions = what
prompt = no
[who]
CN = $name
[what]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOR
# The one of the system: the format of others is not always understood here.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$work/request" -keyout "$work/key" -out "$work/certificate"
/usr/bin/openssl pkcs12 -export -inkey "$work/key" -in "$work/certificate" -passout pass:lume -out "$work/both.p12"
security create-keychain -p lume lume-try.keychain
security set-keychain-settings lume-try.keychain
security unlock-keychain -p lume lume-try.keychain
security import "$work/both.p12" -k lume-try.keychain -P lume -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k lume lume-try.keychain > /dev/null
security list-keychains -d user -s lume-try.keychain login.keychain
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$work/certificate"
security find-identity -v -p codesigning
