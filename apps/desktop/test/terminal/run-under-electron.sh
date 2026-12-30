#!/usr/bin/env bash
# The terminal tests that need the native node-pty, run in DevHub's own Electron
# as Node (ELECTRON_RUN_AS_NODE=1): the interpreter the app's utility processes
# load node-pty in.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled

# This run owns its tmux socket directory (test/tmuxSockets.ts says why).
export TMUX_TMPDIR="$DEVHUB_TEST_SCRATCH"

# Not `exec`: the socket directory has to be read for leaks after the tests.
status=0
ELECTRON_RUN_AS_NODE=1 "$ELECTRON" \
	--test \
	"$TEST_DIR/pty-under-electron.mjs" || status=$?

# Anything still here is a server a test did not end.
TMUX_PROGRAM="$(ELECTRON_RUN_AS_NODE=1 "$ELECTRON" --input-type=module -e '
const { bundledTmuxPath } = await import(process.argv[1] + "/out/test-terminal/main/terminal/bundledTmux.js");
console.log(bundledTmuxPath(process.argv[1]));' "$APP_DIR")"
SOCKET_DIR="$TMUX_TMPDIR/tmux-$(id -u)"
if [ -d "$SOCKET_DIR" ]; then
	for socket in "$SOCKET_DIR"/*; do
		[ -e "$socket" ] || continue
		echo "the PTY tests left a tmux socket behind: $(basename "$socket") — every test that starts a tmux server has to kill it" >&2
		"$TMUX_PROGRAM" -L "$(basename "$socket")" kill-server >/dev/null 2>&1 || true
		status=1
	done
fi

exit "$status"
