#!/usr/bin/env bash
# The extension hosts in DevHub's own Electron (not as Node: the UI host is a
# utility process and the mesh is `MessageChannelMain`s, which exist only in
# Electron's main process): the order of a port's last messages and its
# close (XD's question), and the whole mesh of a Workspace on this machine
# with a real UI host, its death and its restart; and the UI part runner
# (XT4), a sandboxed renderer whose Workers run `ui` parts; and a right area's
# page (`side.html`, built here) drawing a `ui` part's side tab (XT9).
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
(cd "$APP_DIR" && node "$TEST_DIR/build-side-page.mjs")

args=()
# Chromium refuses to run as root with its sandbox on.
[ "$(id -u)" = 0 ] && args+=(--no-sandbox)
run=("$ELECTRON" ${args[@]+"${args[@]}"} "$TEST_DIR/extension-host-under-electron.mjs")
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	run=("$APP_DIR/../../scripts/with-xvfb.sh" "${run[@]}")
fi
"${run[@]}"
