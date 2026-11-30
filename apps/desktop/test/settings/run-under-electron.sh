#!/usr/bin/env bash
# The Settings window's text baselines, measured in DevHub's own Electron
# (layout needs a real page): every label and the first line of its value,
# and text beside smaller text in one control, share a baseline.
# Under xvfb-run on Linux when there is no display.
set -euo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$TEST_DIR/../.." && pwd)"

ELECTRON="$("$APP_DIR/scripts/electron-path.sh")"
if [ ! -x "$ELECTRON" ]; then
	echo "no Electron at $ELECTRON — run 'pnpm install'" >&2
	exit 1
fi

(cd "$APP_DIR" && node "$TEST_DIR/build-page.mjs")

args=()
# Chromium refuses to run as root with its sandbox on.
[ "$(id -u)" = 0 ] && args+=(--no-sandbox)
run=("$ELECTRON" ${args[@]+"${args[@]}"} --disable-gpu "$TEST_DIR/settings-under-electron.mjs")
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	run=(xvfb-run -a -s "-screen 0 1280x1024x24" "${run[@]}")
fi
"${run[@]}"
