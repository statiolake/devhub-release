#!/usr/bin/env bash
# The Editor page in DevHub's own Electron (it needs a real page, Monaco's
# DOM and a display): the bundle, the CSP and the editor worker, and the key
# path in front of Monaco (`docs/editor.md`, F0 of `docs/editor-tasks.md`).
# Under xvfb-run on Linux when there is no display.
set -euo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$TEST_DIR/../.." && pwd)"

ELECTRON="$("$APP_DIR/scripts/electron-path.sh")"
if [ ! -x "$ELECTRON" ]; then
	echo "no Electron at $ELECTRON — run 'pnpm install'" >&2
	exit 1
fi

"$APP_DIR/node_modules/.bin/tsgo" -p "$TEST_DIR/tsconfig.json"
(cd "$APP_DIR" && node "$TEST_DIR/build-page.mjs")

args=()
# Chromium refuses to run as root with its sandbox on.
[ "$(id -u)" = 0 ] && args+=(--no-sandbox)
run=("$ELECTRON" ${args[@]+"${args[@]}"} "$TEST_DIR/editor-under-electron.mjs")
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	run=(xvfb-run -a -s "-screen 0 1280x1024x24" "${run[@]}")
fi
"${run[@]}"
