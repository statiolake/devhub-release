#!/usr/bin/env bash
# The Editor's large-files bench (`bench-large.mjs`, `docs/editor.md` "Large
# files"): the page in DevHub's own Electron, its files read and written by
# main's own modules, locally and over a fake ssh. Not part of `test:pty`: it
# measures, it does not assert. Prints a table; `BENCH_JSON=path` also writes
# the numbers there.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled tsconfig.bench.json
built
scratch editor-bench
# Isolated from any DevHub this shell runs in (CLAUDE.md): its own HOME, no
# tmux of the person's.
home="$DEVHUB_TEST_SCRATCH/home"
mkdir -p "$home"
unset TMUX TMUX_PANE NVIM
export HOME="$home" TMUX_TMPDIR="$DEVHUB_TEST_SCRATCH" BENCH_SCRATCH="$DEVHUB_TEST_SCRATCH"
export XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share"
export XDG_STATE_HOME="$home/.local/state" XDG_CACHE_HOME="$home/.cache"
in_electron "$TEST_DIR/bench-large.mjs"
