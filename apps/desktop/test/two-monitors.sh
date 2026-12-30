#!/usr/bin/env bash
# Runs something in a desktop that nobody sees, with two monitors: two-monitors.sh node --test window.test.mjs
# Xvfb has only one for a program like Chromium. Needs openbox, x11-xserver-utils, xserver-xorg-video-dummy and
# xterm.
set -euo pipefail
settings=$(realpath "$(dirname "${BASH_SOURCE[0]}")/two-monitors.conf")
export DISPLAY=:60

sudo Xorg "$DISPLAY" -noreset -novtswitch -sharevts -config "$settings" 2> /dev/null &
server=$!
trap 'sudo kill $server' EXIT
until xrandr > /dev/null 2>&1; do
  [[ -d /proc/$server ]] || exit 1
  sleep 0.5
done
xrandr --addmode DUMMY1 1280x1024
xrandr --output DUMMY0 --mode 1600x900 --primary --output DUMMY1 --mode 1280x1024 --right-of DUMMY0
# Asking again, the server learns that something is connected to the second one.
xrandr > /dev/null
dbus-run-session -- bash -c 'openbox & xterm & sleep 2; "$@"' - "$@"
