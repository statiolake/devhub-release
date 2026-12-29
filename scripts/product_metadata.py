#!/usr/bin/env python3
"""What DevHub says about itself, and which build this is.

`apps/desktop/product.json` holds what DevHub is called, its bundle
identifier, the oldest macOS it runs on, and the version, URL and
sha256 of every binary the app build bundles (`fetch-binaries.mjs`). The app
reads it from `APP_ROOT/product.json` (`src/main/product.ts`): in a checkout that is this file as it is; the
packaged app gets it with two fields only a build can state, written by
`scripts/package-nightly.py` through `packaged_product()`:

    version   DevHub's version (`apps/desktop/package.json`)
    commit    the DevHub commit the bundle was built from

A source run states no commit, and `devhub --version` says so.

    scripts/product_metadata.py            print the packaged product.json
"""

from __future__ import annotations

import json
import os
import platform
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DESKTOP_DIR = REPO_ROOT / "apps" / "desktop"

PRODUCT_FILE = DESKTOP_DIR / "product.json"
PRODUCT = json.loads(PRODUCT_FILE.read_text())

# The oldest macOS every program DevHub builds runs on: Electron's own minimum
# (`apps/desktop/scripts/build-native.mjs` reads the same).
DARWIN_MINIMUM_VERSION = PRODUCT["darwinMinimumVersion"]

# Every `<os>-<arch>` DevHub is built for, and those of them it reaches over
# SSH: rg is bundled for each, so its pins are the list
# (`apps/desktop/scripts/targets.mjs` reads the same).
TARGETS = tuple(PRODUCT["rgDownloadUrls"])
HOST_TARGETS = tuple(target for target in TARGETS if target.startswith("linux-"))


def host_target() -> str:
	"""The target this machine is, `<os>-<arch>` as `TARGETS` names them."""
	os_name = {"darwin": "darwin", "linux": "linux"}.get(platform.system().lower())
	arch = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64"}.get(platform.machine())
	if os_name is None or arch is None:
		raise SystemExit(f"DevHub is not built for this machine: {platform.system()} {platform.machine()}")
	return f"{os_name}-{arch}"


def npm_electron(desktop: Path) -> Path:
	"""npm's Electron for the `apps/desktop` at `desktop`: the program `scripts/electron-path.sh`
	there names, which downloads it the first time."""
	return Path(
		subprocess.run(
			[str(desktop / "scripts" / "electron-path.sh")],
			check=True,
			capture_output=True,
			text=True,
		).stdout.strip()
	)


def devhub_cache(name: str) -> Path:
	"""What DevHub's builds keep of `name` on this machine: `$XDG_CACHE_HOME/devhub/<name>`,
	else `~/.cache/devhub/<name>`."""
	base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
	return Path(base) / "devhub" / name


def pinned_clone(repository: str, tag: str, commit: str, into: Path) -> Path:
	"""`repository` at `tag`, which upstream may move: refused unless it is still `commit`."""
	subprocess.run(["git", "clone", "--quiet", "--depth", "1", "--branch", tag, repository, str(into)], check=True)
	head = head_of(into)
	if head != commit:
		raise SystemExit(f"{tag} of {repository} is {head} upstream, not the pinned {commit}; refusing to build it")
	return into


def head_of(tree: Path) -> str:
	return subprocess.run(
		["git", "-C", str(tree), "rev-parse", "HEAD"],
		check=True,
		capture_output=True,
		text=True,
	).stdout.strip()


def devhub_commit() -> str:
	"""The DevHub commit this build is being made from.

	A checkout with no commits at all is the only way this fails, and it fails
	loudly: a build that cannot say which source it came from is not one worth
	shipping.
	"""
	return head_of(REPO_ROOT)


def devhub_version() -> str:
	"""Which DevHub this is, as `apps/desktop/package.json` states it, once."""
	return json.loads((DESKTOP_DIR / "package.json").read_text())["version"]


def packaged_product() -> dict[str, object]:
	"""The packaged app's product.json: the static file, the version and the commit."""
	return {**PRODUCT, "version": devhub_version(), "commit": devhub_commit()}


def main() -> int:
	json.dump(packaged_product(), sys.stdout, indent="\t")
	sys.stdout.write("\n")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
