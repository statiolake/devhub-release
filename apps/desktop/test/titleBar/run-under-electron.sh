#!/usr/bin/env bash
# The title bar's layout, and the window's drag band, measured in DevHub's own Electron
# (layout needs a real page): a very long title is cut in the room between the
# window's lights and controls and never runs under one, at narrow and wide
# widths.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

built
in_electron --disable-gpu "$TEST_DIR/title-bar-under-electron.mjs"

# The window's drag band, read off Electron's own hit-test region, which it
# logs with ELECTRON_DEBUG_DRAGGABLE_REGIONS (an unpackaged run only).
log="$APP_DIR/out/test-title-bar/drag-regions.log"
rm -f "$log"
export ELECTRON_DEBUG_DRAGGABLE_REGIONS=1 ELECTRON_ENABLE_LOGGING=file ELECTRON_LOG_FILE="$log"
in_electron --disable-gpu "$TEST_DIR/drag-band-under-electron.mjs"
