#!/usr/bin/env bash
# DevHub's browser, end to end, in DevHub's own Electron (not as Node: it
# needs a document's webviews, their debugger and a display): the attacks on
# DevHub's own UI refused through both roads, a hidden tab driven, the
# on/off switch, take-over, incognito, and Playwright over the CDP endpoint.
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

"$APP_DIR/node_modules/typescript-native/bin/tsc" -p "$TEST_DIR/tsconfig.json"
(cd "$APP_DIR" && node "$TEST_DIR/build-page.mjs")

# The test's scratch, its Electron profile in it, is removed here once
# Electron and its processes have gone. Removed from inside, just before the
# exit, it raced Chromium's own late writes to the profile on a loaded
# machine (ENOTEMPTY), and the run hung on the rejection.
scratch="$(mktemp -d "${TMPDIR:-/tmp}/devhub-browser-test-XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export DEVHUB_TEST_SCRATCH="$scratch"

args=()
# Chromium refuses to run as root with its sandbox on.
[ "$(id -u)" = 0 ] && args+=(--no-sandbox)
run=("$ELECTRON" ${args[@]+"${args[@]}"} "$TEST_DIR/browser-under-electron.mjs")
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	run=("$APP_DIR/../../scripts/with-xvfb.sh" "${run[@]}")
fi
"${run[@]}"
