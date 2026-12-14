#!/usr/bin/env bash
# The title bar's layout, and the window's drag band, measured in DevHub's own Electron
# (layout needs a real page): a very long title is cut in the room between the
# window's lights and controls and never runs under one, at narrow and wide
# widths.
# On an Xvfb display of its own on Linux when there is none
# (scripts/with-xvfb.sh).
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
xvfb=()
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	xvfb=("$APP_DIR/../../scripts/with-xvfb.sh")
fi
"${xvfb[@]+"${xvfb[@]}"}" "$ELECTRON" ${args[@]+"${args[@]}"} --disable-gpu "$TEST_DIR/title-bar-under-electron.mjs"

# The window's drag band, read off Electron's own hit-test region, which it
# logs with ELECTRON_DEBUG_DRAGGABLE_REGIONS (an unpackaged run only).
log="$APP_DIR/out/test-title-bar/drag-regions.log"
rm -f "$log"
ELECTRON_DEBUG_DRAGGABLE_REGIONS=1 ELECTRON_ENABLE_LOGGING=file ELECTRON_LOG_FILE="$log" \
	"${xvfb[@]+"${xvfb[@]}"}" "$ELECTRON" ${args[@]+"${args[@]}"} --disable-gpu "$TEST_DIR/drag-band-under-electron.mjs"
