#!/usr/bin/env bash
# The Editor page in DevHub's own Electron.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
# With EDITOR_SHOTS the page is drawn at 2x: its 1000x700 window needs 2000x1400
# pixels, which Xvfb's default 1280x1024 screen does not have, and the window
# would be clamped to the screen.
[ -n "${EDITOR_SHOTS:-}" ] && SCREEN=2560x1600x24
in_electron "$TEST_DIR/editor-under-electron.mjs"
