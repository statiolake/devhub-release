#!/usr/bin/env bash
# The Editor's large-files bench (`bench-large.mjs`, `docs/editor.md` "Large
# files"): the page in DevHub's own Electron, its files read and written by
# main's own modules, locally and over a fake ssh. Not part of `test:pty`: it
# measures, it does not assert. Prints a table; `BENCH_JSON=path` also writes
# the numbers there.
set -euo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$TEST_DIR/../.." && pwd)"

ELECTRON="$("$APP_DIR/scripts/electron-path.sh")"
if [ ! -x "$ELECTRON" ]; then
	echo "no Electron at $ELECTRON — run 'pnpm install'" >&2
	exit 1
fi

"$APP_DIR/node_modules/typescript-native/bin/tsc" -p "$TEST_DIR/tsconfig.bench.json"
(cd "$APP_DIR" && node "$TEST_DIR/build-page.mjs")

# Isolated from any DevHub this shell runs in (CLAUDE.md): its own HOME, no
# tmux of the person's.
scratch="$(mktemp -d "${TMPDIR:-/tmp}/devhub-editor-bench-XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/home"
args=()
# Chromium refuses to run as root with its sandbox on.
[ "$(id -u)" = 0 ] && args+=(--no-sandbox)
run=(env -u TMUX -u TMUX_PANE -u NVIM HOME="$scratch/home" TMUX_TMPDIR="$scratch"
	XDG_CONFIG_HOME="$scratch/home/.config" XDG_DATA_HOME="$scratch/home/.local/share"
	XDG_STATE_HOME="$scratch/home/.local/state" XDG_CACHE_HOME="$scratch/home/.cache"
	BENCH_SCRATCH="$scratch"
	"$ELECTRON" ${args[@]+"${args[@]}"} "$TEST_DIR/bench-large.mjs")
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
	run=("$APP_DIR/../../scripts/with-xvfb.sh" "${run[@]}")
fi
"${run[@]}"
