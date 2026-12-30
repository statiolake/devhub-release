#!/usr/bin/env bash
# Build DevHub.app from a clean clone, in one command: `pnpm build` at the
# repository root, and the nightly's build (README.md, "Building the app").
#
# The Xcode command line tools are asked for and not installed: installing them
# opens a system dialog that is the user's to answer.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

die() { printf '\nbuild-app.sh: %s\n' "$1" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "DevHub.app is a macOS bundle; this machine is $(uname -s)."
[ "$(uname -m)" = "arm64" ] || die "DevHub is built for Apple Silicon; this machine is $(uname -m)."
xcode-select -p >/dev/null 2>&1 || die "the Xcode command line tools are missing. Install them with: xcode-select --install"
command -v python3 >/dev/null 2>&1 || die "python3 is missing. Install it (Xcode command line tools ship one, as does Homebrew's python)."
command -v pnpm >/dev/null 2>&1 || die "pnpm is missing. Enable it with: corepack enable (it reads the version from package.json)"

printf '\n==> workspace dependencies\n'
pnpm install --frozen-lockfile
apps/desktop/scripts/electron-path.sh >/dev/null

printf '\n==> DevHub packages\n'
pnpm run build:packages

# `--no-zip` is ours, not package-nightly.py's: stop at dist/DevHub.app. The CI
# build uses it — its bundle is tested and thrown away, so the zip would be
# minutes spent on an archive nobody downloads.
ZIP_ARGS=(--zip)
PASS=()
for arg in "$@"; do
	if [ "$arg" = "--no-zip" ]; then
		ZIP_ARGS=()
	else
		PASS+=("$arg")
	fi
done

printf '\n==> DevHub.app\n'
# (The `${a[@]+...}` spelling: macOS's bash 3.2 calls an empty array unbound
# under `set -u`.)
exec scripts/package-nightly.py --out-dir dist ${ZIP_ARGS[@]+"${ZIP_ARGS[@]}"} ${PASS[@]+"${PASS[@]}"}
