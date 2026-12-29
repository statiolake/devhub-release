#!/usr/bin/env bash
# The Editor page in DevHub's own Electron (it needs a real page, Monaco's
# DOM and a display): the bundle, the CSP and the editor worker, and the key
# path in front of Monaco (`docs/editor.md`).
. "$(dirname "${BASH_SOURCE[0]}")/../under-electron.sh"

compiled
built
scratch editor
# With EDITOR_SHOTS the page is drawn at 2x (a Retina display): its 1000x700
# window needs 2000x1400 pixels, which Xvfb's default 1280x1024 screen does not
# have; there the window is clamped to the screen and every test that depends on
# the page's size reads a smaller page than it opened.
[ -n "${EDITOR_SHOTS:-}" ] && SCREEN=2560x1600x24
in_electron "$TEST_DIR/editor-under-electron.mjs"
