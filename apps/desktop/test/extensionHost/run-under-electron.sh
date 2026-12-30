#!/usr/bin/env bash
# The extension hosts in DevHub's own Electron
# (`extension-host-under-electron.mjs` says what is held, and why not in vitest).
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built build-page-host-page.mjs
in_electron "$TEST_DIR/extension-host-under-electron.mjs"
