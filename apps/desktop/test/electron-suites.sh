#!/usr/bin/env bash
# The Electron suites (`test:pty`): a folder here that has a
# `run-under-electron.sh` is one, and there is no other list of them. One at a
# time, the latency guard last: its bounds are a machine with nothing else to
# do (docs/decisions/window.md, "The latency guard").
#
#   test/electron-suites.sh          run them
#   test/electron-suites.sh --list   name them, a line each, without the guard:
#                                    those that may run side by side
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

suites=()
for suite in */run-under-electron.sh; do
	[ "$suite" = latency/run-under-electron.sh ] || suites+=("${suite%%/*}")
done
if [ "${1:-}" = --list ]; then
	printf '%s\n' "${suites[@]}"
	exit
fi
for suite in "${suites[@]}" latency; do "$suite/run-under-electron.sh"; done
