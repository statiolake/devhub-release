#!/usr/bin/env bash
# The Editor page in DevHub's own Electron (it needs a real page, Monaco's
# DOM and a display): the bundle, the CSP and the editor worker, and the key
# path in front of Monaco (`docs/editor.md`, F0 of `docs/editor-tasks.md`).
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

"$APP_DIR/node_modules/.bin/tsgo" -p "$TEST_DIR/tsconfig.json"
(cd "$APP_DIR" && node "$TEST_DIR/build-page.mjs")

# The test's scratch, its Electron profile in it, is removed here once
# Electron and its processes have gone. Removed from inside, just before the
# exit, it raced Chromium's own late writes to the profile on a loaded
# machine (ENOTEMPTY), and the run hung on the rejection.
scratch="$(mktemp -d "${TMPDIR:-/tmp}/devhub-editor-test-XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export DEVHUB_TEST_SCRATCH="$scratch"

args=()
# Chromium refuses to run as root with its sandbox on.
[ "$(id -u)" = 0 ] && args+=(--no-sandbox)
run=("$ELECTRON" ${args[@]+"${args[@]}"} "$TEST_DIR/editor-under-electron.mjs")
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	# With EDITOR_SHOTS the page is drawn at 2x (a Retina display): its
	# 1000x700 window needs 2000x1400 pixels, which Xvfb's default 1280x1024
	# screen does not have; there the window is clamped to the screen and
	# every test that depends on the page's size reads a smaller page than
	# it opened.
	screen=()
	[ -n "${EDITOR_SHOTS:-}" ] && screen=(--screen 2560x1600x24)
	run=("$APP_DIR/../../scripts/with-xvfb.sh" ${screen[@]+"${screen[@]}"} "${run[@]}")
fi
"${run[@]}"
