#!/usr/bin/env bash
# Runs something where there is a screen to look at and, on a Mac, somebody to answer the system:
# attended.sh node --test apps/desktop/test/window.test.mjs
set -euo pipefail
here=$(dirname "${BASH_SOURCE[0]}")
if [[ $OSTYPE == linux* ]]; then exec "$here/two-monitors.sh" "$@"; fi
if [[ $OSTYPE == darwin* ]]; then
  swift "$here/attend.swift" 900 &
  person=$!
  trap 'kill $person' EXIT
fi
"$@"
