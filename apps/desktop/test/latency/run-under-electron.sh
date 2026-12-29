#!/usr/bin/env bash
# The latency guard, in DevHub's own Electron: a key's way to the screen in
# a terminal and in Monaco while three conversations stream, in one document
# (`docs/decisions/window.md`). It needs a real page, real input through X
# and a display.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
scratch latency
in_electron "$TEST_DIR/latency-under-electron.mjs"
