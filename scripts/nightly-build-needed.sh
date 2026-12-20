#!/usr/bin/env bash
# Decide whether tonight's nightly has anything new to package.
#
# Each nightly is a release of its own, and the newest is the repository's
# latest release (nightly.yml). Rebuilding a commit the latest nightly was
# already built from produces an equivalent app under a new tag and spends two
# hours of a macOS runner. So: build when the commit being packaged is not the
# commit the latest release was cut from, and when there is no latest release
# or it is not a nightly.
#
#   GITHUB_REPOSITORY=<owner>/<repo> scripts/nightly-build-needed.sh <sha>
#
# Prints `needed=true|false` and `reason=<sentence>` on stdout, and appends the
# same lines to $GITHUB_OUTPUT when the workflow set one. Run it by hand against
# any sha to see what the schedule would decide.
#
# Needs `gh` authenticated against the repository (GH_TOKEN in the workflow).
set -euo pipefail

if [ "$#" -ne 1 ]; then
	echo "usage: $(basename "$0") <sha>" >&2
	exit 2
fi
SHA="$1"

emit() {
	echo "$1"
	if [ -n "${GITHUB_OUTPUT:-}" ]; then
		echo "$1" >> "$GITHUB_OUTPUT"
	fi
}

decide() {
	emit "needed=$1"
	emit "reason=$2"
	exit 0
}

REPO="${GITHUB_REPOSITORY:?set GITHUB_REPOSITORY to the repository the nightly is published on (<owner>/<repo>)}"

ERR="$(mktemp)"
trap 'rm -f "$ERR"' EXIT
if ! LATEST="$(gh api "repos/$REPO/releases/latest" --jq .tag_name 2>"$ERR")"; then
	if ! grep -q "HTTP 404" "$ERR"; then
		cat "$ERR" >&2
		echo "Could not ask $REPO for its latest release (above), so nothing is decided." >&2
		exit 1
	fi
	decide true "$REPO has no latest release yet"
fi
case "$LATEST" in
nightly-*) ;;
*) decide true "$REPO's latest release, $LATEST, is not a nightly" ;;
esac

# What the latest nightly was built from. `gh release create --target <sha>`
# writes a lightweight tag, so the tag ref points straight at the commit. An
# immutable release's tag cannot move.
RELEASED="$(gh api "repos/$REPO/git/ref/tags/$LATEST" --jq '.object.sha')"

if [ "$RELEASED" = "$SHA" ]; then
	decide false "the latest nightly, $LATEST, is already built from $SHA"
fi
decide true "main moved to $SHA; the latest nightly, $LATEST, stands at $RELEASED"
