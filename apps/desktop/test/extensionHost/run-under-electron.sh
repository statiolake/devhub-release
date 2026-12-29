#!/usr/bin/env bash
# The extension hosts in DevHub's own Electron (not as Node: the UI host is a
# utility process and the mesh is `MessageChannelMain`s, which exist only in
# Electron's main process): the order of a port's last messages and its
# close, and the whole mesh of a Workspace on this machine
# with a real UI host, its death and its restart; and the UI part runner,
# a sandboxed renderer whose Workers run `ui` parts; and an
# extension's page alone in a document (`page.html`, built here) drawing a
# `ui` part's page.
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built build-page-host-page.mjs
scratch extension-host
in_electron "$TEST_DIR/extension-host-under-electron.mjs"
