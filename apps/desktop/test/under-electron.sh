# What every suite in DevHub's own Electron does around its tests. Sourced by
# its `run-under-electron.sh`:
#
#     compiled [tsconfig.json]     the suite's TypeScript
#     built [build-page.mjs]       the page it opens
#     scratch <name>               a directory of the run's own, $DEVHUB_TEST_SCRATCH
#     in_electron <arg>...         Electron, on an Xvfb display of its own on Linux
#                                  when there is none (scripts/with-xvfb.sh)
#
# TEST_DIR is the suite's directory, APP_DIR apps/desktop, ELECTRON npm's.
set -euo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[1]}")" && pwd)"
APP_DIR="$(cd "$TEST_DIR/../.." && pwd)"
ELECTRON="$("$APP_DIR/scripts/electron-path.sh")"

compiled() { "$APP_DIR/node_modules/typescript-native/bin/tsc" -p "$TEST_DIR/${1:-tsconfig.json}"; }

built() { (cd "$APP_DIR" && node "$TEST_DIR/${1:-build-page.mjs}"); }

# Removed here once Electron and its processes have gone, its profile among
# what is in it. Removed from inside, just before the exit, it raced
# Chromium's own late writes to the profile on a loaded machine (ENOTEMPTY),
# and the run hung on the rejection.
scratch() {
	DEVHUB_TEST_SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/devhub-$1-test-XXXXXX")"
	export DEVHUB_TEST_SCRATCH
	trap 'rm -rf "$DEVHUB_TEST_SCRATCH"' EXIT
}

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
