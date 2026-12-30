#!/usr/bin/env bash
# The title bar's layout and the window's drag band, measured in DevHub's own Electron:
# layout needs a real page.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

built
in_electron --disable-gpu "$TEST_DIR/title-bar-under-electron.mjs"

# ELECTRON_DEBUG_DRAGGABLE_REGIONS is heard by an unpackaged run only.
log="$APP_DIR/out/test-title-bar/drag-regions.log"
rm -f "$log"
export ELECTRON_DEBUG_DRAGGABLE_REGIONS=1 ELECTRON_ENABLE_LOGGING=file ELECTRON_LOG_FILE="$log"
in_electron --disable-gpu "$TEST_DIR/drag-band-under-electron.mjs"
