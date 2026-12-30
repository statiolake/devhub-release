#!/usr/bin/env bash
# The latency guard needs a real page, real input through X and a display.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
in_electron "$TEST_DIR/latency-under-electron.mjs"
