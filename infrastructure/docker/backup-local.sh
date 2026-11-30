#!/usr/bin/env bash
# Called by the LUME user timer. No database port or recovery key needed.
set -euo pipefail
umask 077
config="${LUME_BACKUP_CONFIG:-$HOME/.local/share/lume-production/backup}"
db="${LUME_DB_CONTAINER:-lume-production-db}"
day=$(date -u +%F)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
exec 9>"$config/lock"
flock -n 9 || exit 0
export GIT_SSH_COMMAND="ssh -p 443 -o Hostname=ssh.github.com -o HostKeyAlias=github.com -i '$config/deploy' -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile='$config/known_hosts' -o ConnectTimeout=12"
git clone --quiet --depth 1 git@github.com:bgaiola/lume-backups.git "$work/vault"
target="daily/$day.dump.gpg"
if [[ -s "$work/vault/$target" ]]; then exit 0; fi
export GNUPGHOME="$work/gnupg"
mkdir -m 700 "$GNUPGHOME"
gpg --batch --quiet --import "$config/recipient.asc"
fingerprint=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr" && !f {f=$10} END {print f}')
test -n "$fingerprint"
mkdir -p "$work/vault/daily"
docker exec "$db" pg_dump -U lume -d lume -Fc --no-owner --no-privileges |
  gpg --batch --trust-model always --recipient "$fingerprint" --output "$work/vault/$target" --encrypt
test -s "$work/vault/$target"
api=lume-production-api-1
if docker exec "$api" test -s /app/apps/api/data/waitlist.jsonl; then
  docker exec "$api" cat /app/apps/api/data/waitlist.jsonl |
    gpg --batch --trust-model always --recipient "$fingerprint" --output "$work/vault/daily/$day.waitlist.gpg" --encrypt
fi
git -C "$work/vault" add daily/
git -C "$work/vault" -c user.name='LUME backup' -c user.email='backup@lume.invalid' commit --quiet -m 'backup: encrypted daily snapshot'
git -C "$work/vault" push --quiet origin HEAD:main
