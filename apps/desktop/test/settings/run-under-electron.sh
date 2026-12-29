#!/usr/bin/env bash
# The Settings window's rows, measured in DevHub's own Electron (layout
# needs a real page): every row is the row the design language states
# (test/settings/rows.mjs).
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

built
in_electron --disable-gpu "$TEST_DIR/settings-under-electron.mjs"
