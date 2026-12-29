#!/usr/bin/env bash
# DevHub's browser, end to end, in DevHub's own Electron (not as Node: it
# needs a document's webviews, their debugger and a display): the attacks on
# DevHub's own UI refused through both roads, a hidden tab driven, the
# on/off switch, take-over, incognito, and Playwright over the CDP endpoint.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
scratch browser
in_electron "$TEST_DIR/browser-under-electron.mjs"
