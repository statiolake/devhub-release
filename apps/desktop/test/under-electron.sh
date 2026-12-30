# What every suite in DevHub's own Electron does around its tests. Sourced by
# its `run-under-electron.sh`:
#
#     compiled [tsconfig.json]     the suite's TypeScript
#     built [build-page.mjs]       the page it opens
#     in_electron <arg>...         Electron, on an Xvfb display of its own on Linux
#                                  when there is none (scripts/with-xvfb.sh)
#
# The suite is a run of tests with a folder of its own (`harness/inTestRun.mjs`):
# $DEVHUB_TEST_SCRATCH, its temporary place too. It is removed there, once
# Electron and its processes have gone, its profile among what is in it: removed
# from inside, just before the exit, it raced Chromium's own late writes to the
# profile on a loaded machine (ENOTEMPTY), and the run hung on the rejection.
#
# TEST_DIR is the suite's directory, APP_DIR apps/desktop, ELECTRON npm's.
set -euo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[1]}")" && pwd)"
APP_DIR="$(cd "$TEST_DIR/../.." && pwd)"
[ -n "${DEVHUB_TEST_SCRATCH:-}" ] || exec node "$APP_DIR/test/harness/inTestRun.mjs" "$BASH" "${BASH_SOURCE[1]}" "$@"
# Electron's own profile, where a suite names none; no two suites share one.
export XDG_CONFIG_HOME="$DEVHUB_TEST_SCRATCH/config"
mkdir -p "$XDG_CONFIG_HOME"
ELECTRON="$("$APP_DIR/scripts/electron-path.sh")"

compiled() { "$APP_DIR/node_modules/typescript-native/bin/tsc" -p "$TEST_DIR/${1:-tsconfig.json}"; }

built() { (cd "$APP_DIR" && node "$TEST_DIR/${1:-build-page.mjs}"); }

# SCREEN is the Xvfb screen's size, where its own default is too small.
in_electron() {
	local display=() sandbox=()
	# Chromium refuses to run as root with its sandbox on.
	[ "$(id -u)" = 0 ] && sandbox=(--no-sandbox)
	if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
		display=("$APP_DIR/../../scripts/with-xvfb.sh" ${SCREEN:+--screen "$SCREEN"})
	fi
	${display[@]+"${display[@]}"} "$ELECTRON" ${sandbox[@]+"${sandbox[@]}"} "$@"
}
