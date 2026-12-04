#!/usr/bin/env bash
# The title bar's layout, measured in DevHub's own Electron
# (layout needs a real page): a very long title is cut in the room between the
# window's lights and controls and never runs under one, at narrow and wide
# widths.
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
run=("$ELECTRON" ${args[@]+"${args[@]}"} --disable-gpu "$TEST_DIR/title-bar-under-electron.mjs")
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	run=(xvfb-run -a -s "-screen 0 1280x1024x24" "${run[@]}")
fi
"${run[@]}"
