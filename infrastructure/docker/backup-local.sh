#!/usr/bin/env bash
# Called by the LUME user timer. No database port or recovery key needed.
set -euo pipefail
umask 077
config="${LUME_BACKUP_CONFIG:-$HOME/.local/share/lume-production/backup}"
db="${LUME_DB_CONTAINER:-lume-production-db}"
api="${LUME_API_CONTAINER:-lume-production-api-1}"
vault="${LUME_BACKUP_REMOTE:-git@github.com:bgaiola/lume-backups.git}"
# The privacy page says how long a copy is kept. A test compares both.
keep_days=35
# If copies have been failing, the last good ones stay, however old they are.
keep_at_least=7

day=$(date -u +%F)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
exec 9>"$config/lock"
flock -n 9 || exit 0
# The ones made before each deployment stay on this machine, for as long at most.
find "$config" -path '*/before/*' -name '*.dump*' -mtime +"$((keep_days - 1))" -delete
export GIT_SSH_COMMAND="ssh -p 443 -o Hostname=ssh.github.com -o HostKeyAlias=github.com -i '$config/deploy' -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile='$config/known_hosts' -o ConnectTimeout=12"
git clone --quiet --depth 1 "$vault" "$work/vault"
cd "$work/vault"
target="daily/$day.dump.gpg"
if [[ -s "$target" ]]; then exit 0; fi
base=$(git rev-parse --verify --quiet HEAD || true)

export GNUPGHOME="$work/gnupg"
mkdir -m 700 "$GNUPGHOME"
gpg --batch --quiet --import "$config/recipient.asc"
fingerprint=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr" && !f {f=$10} END {print f}')
test -n "$fingerprint"
seal() { gpg --batch --trust-model always --recipient "$fingerprint" --output "$1" --encrypt; }
mkdir -p daily
docker exec "$db" pg_dump -U lume -d lume -Fc --no-owner --no-privileges | seal "$target"
test -s "$target"
if docker exec "$api" test -s /app/apps/api/data/waitlist.jsonl; then
  docker exec "$api" cat /app/apps/api/data/waitlist.jsonl | seal "daily/$day.waitlist.gpg"
fi

oldest=$(date -u -d "$day -$((keep_days - 1)) days" +%F)
mapfile -t days < <(printf '%s\n' daily/*.dump.gpg | sed -E 's|^daily/([0-9-]{10})\..*|\1|' | sort -r)
for old in "${days[@]:keep_at_least}"; do
  if [[ "$old" < "$oldest" ]]; then rm -f -- "daily/$old".*; fi
done

# One commit without a past. A copy that is removed is not left in the history,
# and the lease stops this if anybody else has written in the meantime.
git add --all daily/
commit=$(git -c user.name='LUME backup' -c user.email='backup@lume.invalid' commit-tree "$(git write-tree)" -m 'backup: encrypted daily copies')
git push --quiet --force-with-lease="main:$base" origin "$commit:refs/heads/main"
