#!/usr/bin/env bash
# Where the keyboard is after a press in the Sidebar, measured in DevHub's
# own Electron with the real ShellWindow and the document's real keyboard
# rules (focus needs a real window).
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
in_electron --disable-gpu "$TEST_DIR/shell-focus-under-electron.mjs"
