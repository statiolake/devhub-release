#!/usr/bin/env bash
# Where the keyboard is after a press in the Sidebar, in DevHub's own Electron:
# focus needs a real window.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
in_electron --disable-gpu "$TEST_DIR/shell-focus-under-electron.mjs"
