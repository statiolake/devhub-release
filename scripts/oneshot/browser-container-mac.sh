#!/usr/bin/env bash
# DISPOSABLE one-shot check (delete after the answer is recorded; not product code).
#
# What: on macOS, does a <webview> vs a WebContentsView tab (focusOnNavigation:false,
# setWindowOpenHandler, host.webContents.focus() on window focus) keep DevHub's
# keyboard focus and IME composition when an agent sends a trusted press
# (sendInputEvent / CDP Input.dispatchMouseEvent) with the tab visible or hidden;
# whether navigation, page focus(), CDP DOM.focus/insertText, setVisible/setBounds,
# attach/detach or window.open move the focus; tab-to-tab composition; and whether
# a hidden tab or one under another view still renders (rAF, capturePage) -- the
# macOS-occlusion unknown. Port of the Linux/Xvfb spike. IME is synthetic
# (CDP Input.imeSetComposition), as on Linux.
#
# Run (from the repo root, after `pnpm install`):
#   scripts/oneshot/browser-container-mac.sh            # ~2-5 min
#   scripts/oneshot/browser-container-mac.sh --manual   # + 60 s real-IME step
# It opens windows briefly (keep the Mac idle and do not touch the mouse/keyboard,
# except in --manual). It runs DevHub's own Electron in an isolated environment
# (own HOME/XDG/TMUX_TMPDIR/user-data-dir under a temp dir, env allowlist), so it
# never joins a running DevHub or its tmux server. Paste back the table printed
# at the end (or the JSON file whose path is printed).
set -euo pipefail

manual=0 force=0
for a in "$@"; do case "$a" in
  --manual) manual=1 ;; --force-linux) force=1 ;;
  *) echo "usage: $0 [--manual]" >&2; exit 2 ;; esac; done
if [ "$(uname -s)" != Darwin ] && [ "$force" = 0 ]; then
  echo "browser-container-mac.sh: this check is for macOS (uname: $(uname -s)). Run it on the Mac." >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
ELECTRON="$("$ROOT/apps/desktop/scripts/electron-path.sh")" || {
  echo "Electron not found: run \`pnpm install\` in $ROOT first." >&2; exit 1; }

out="$(mktemp "${TMPDIR:-/tmp}/devhub-browser-container-XXXXXX")"; mv "$out" "$out.json"; out="$out.json"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/devhub-bc-XXXXXX")"
pid=""
cleanup() { [ -n "$pid" ] && kill "$pid" 2>/dev/null || true; rm -rf "$scratch"; }
trap cleanup EXIT INT TERM
mkdir -p "$scratch/home" "$scratch/tmp" "$scratch/tmux"

extra=()
[ "$force" = 1 ] && extra+=(--no-sandbox)
envs=(PATH="$PATH" LANG="${LANG:-en_US.UTF-8}" HOME="$scratch/home"
  XDG_CONFIG_HOME="$scratch/home/.config" XDG_CACHE_HOME="$scratch/home/.cache"
  XDG_DATA_HOME="$scratch/home/.local/share" XDG_STATE_HOME="$scratch/home/.local/state"
  TMUX_TMPDIR="$scratch/tmux" TMPDIR="$scratch/tmp"
  CHECK_SCRATCH="$scratch" CHECK_OUT="$out" CHECK_MANUAL="$manual")
[ -n "${DISPLAY:-}" ] && envs+=(DISPLAY="$DISPLAY")

echo "Electron: $ELECTRON"
echo "Running (windows will open for a few minutes; do not touch the keyboard/mouse)..."
env -i "${envs[@]}" "$ELECTRON" ${extra[@]+"${extra[@]}"} --user-data-dir="$scratch/ud" "$HERE/browser-container-mac.cjs" &
pid=$!
limit=$((manual ? 780 : 720))
( sleep "$limit"; kill "$pid" 2>/dev/null ) 2>/dev/null &
watchdog=$!
rc=0; wait "$pid" || rc=$?
kill "$watchdog" 2>/dev/null || true
pid=""
[ -s "$out" ] || echo "No result written (Electron exit $rc)." >&2
echo "Result JSON: $out"
exit 0
