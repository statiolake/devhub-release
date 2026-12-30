#!/usr/bin/env bash
# DevHub's browser, end to end, in DevHub's own Electron.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
in_electron "$TEST_DIR/browser-under-electron.mjs"
