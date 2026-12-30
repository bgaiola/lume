#!/usr/bin/env bash
# Puts one commit in production on this machine: API and signaling.
#
#   infrastructure/docker/deploy.sh             the newest commit of main
#   infrastructure/docker/deploy.sh <commit>    that one, also before it is in main
#   infrastructure/docker/deploy.sh --back      the version that was running before
#
# The commit has to be on GitHub with its checks passed. It is built from what
# is in it, and not from the files of this folder. If it does not come up, the
# version that was there comes back by itself.
set -euo pipefail
umask 077

state="${LUME_STATE:-$HOME/.local/share/lume-production}"
project="${LUME_PROJECT:-lume-production}"
image="${LUME_IMAGE:-lume-server}"
db="${LUME_DB_CONTAINER:-lume-production-db}"
read -r -a health <<<"${LUME_HEALTH:-https://api.lumeapp.es/health https://signaling.lumeapp.es/health}"
# The daily copy throws them away when their time comes.
before="$state/backup/before"
copies=3

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
say() { printf '%s\n' "$*" >&2; }
fail() { say "$*"; exit 1; }

exec 9>"$state/deploy.lock"
flock -n 9 || fail 'Another deployment is running.'

compose() { docker compose -p "$project" --env-file "$state/compose.env" -f "$1/production.yml" "${@:2}"; }

# Which version each address answers with, from outside.
live() {
  local url release
  for url in "${health[@]}"; do
    release=$(curl -fsS --max-time 10 "$url" | grep -o '"release":"[^"]*"' | cut -d'"' -f4) || release=''
    printf '%s %s\n' "$url" "${release:-does not answer}"
  done
}

# Starts whatever `production` names, and waits for it to be healthy. The image
# is replaced service by service, and the tunnel only if it was not there.
start() {
  compose "$1" up -d --no-deps --wait --wait-timeout 150 api signaling &&
    compose "$1" up -d --no-recreate tunnel
}

go_back() {
  docker image inspect "$image:previous" >/dev/null 2>&1 || fail 'There is no earlier version on this machine.'
  docker tag "$image:previous" "$image:production"
  start "$here" || fail 'The earlier version does not come up either. Look at: docker logs '"$project"'-api-1'
}

if [[ "${1:-}" == '--back' ]]; then
  go_back
  say 'The earlier version is running.'
  live
  exit 0
fi

cd "$here/../.."
git fetch --quiet origin
commit=$(git rev-parse --verify --quiet "${1:-origin/main}^{commit}") || fail "There is no commit ${1:-origin/main}."
[[ -n $(git branch --remotes --contains "$commit") ]] || fail 'That commit is not on GitHub yet.'

checks=$(gh api --paginate "repos/{owner}/{repo}/commits/$commit/check-runs" \
  --jq '.check_runs[] | [.conclusion // .status, .name] | @tsv')
grep -q '^success' <<<"$checks" || fail 'No check has passed for that commit.'
pending=$(grep -vE '^(success|neutral|skipped)' <<<"$checks" || true)
[[ -z "$pending" ]] || fail "Its checks have not passed:"$'\n'"$pending"

say "Building $commit"
# None of it is a secret, and the services run as somebody else, who has to read it.
(umask 022 && git archive "$commit" | tar -x -C "$work")
docker build --quiet --label lume.deploy=1 --build-arg "LUME_RELEASE=$commit" \
  -t "$image:${commit:0:12}" -f "$work/infrastructure/docker/server.Dockerfile" "$work" >/dev/null

say 'Copying the database'
mkdir -p "$before"
copy="$before/$(date -u +%FT%H%M%SZ)-${commit:0:12}.dump"
docker exec "$db" pg_dump -U lume -d lume -Fc --no-owner --no-privileges >"$copy.part"
[[ -s "$copy.part" ]] || fail 'The copy of the database is empty.'
mv "$copy.part" "$copy"
find "$before" -name '*.dump' | sort -r | tail -n +$((copies + 1)) | xargs -r rm -f --

if docker image inspect "$image:production" >/dev/null 2>&1; then
  docker tag "$image:production" "$image:previous"
fi
docker tag "$image:${commit:0:12}" "$image:production"

say 'Starting it'
wrong=''
if start "$work/infrastructure/docker"; then
  for _ in 1 2 3 4 5 6; do
    wrong=$(live | grep -v " $commit\$" || true)
    [[ -z "$wrong" ]] && break
    sleep "${LUME_PAUSE:-5}"
  done
else
  wrong='It does not start.'
fi
if [[ -n "$wrong" ]]; then
  say "$wrong"
  docker logs --tail 20 "$project-api-1" >&2 || true
  say 'Going back to the version that was there.'
  go_back
  fail 'The new version has not been left in production. The database copy is in '"$copy"
fi

# The daily copy is part of the version too.
install -m 700 "$work/infrastructure/docker/backup-local.sh" "$state/backup/run.sh"
# The current one, the earlier one and one more. Images made by hand are left alone.
docker image ls --filter label=lume.deploy=1 --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' |
  grep -v -e ':production$' -e ':previous$' | sort -r | tail -n +4 | cut -f2 |
  xargs -r docker image rm >/dev/null || true

say "In production: $commit"
live
if ! git merge-base --is-ancestor "$commit" origin/main; then
  say 'It is not in main yet. The two sites are published when it gets there.'
fi
