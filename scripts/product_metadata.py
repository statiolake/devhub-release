#!/usr/bin/env python3
"""What DevHub says about itself, and which build this is. The packaged app's `product.json` has one
field that only a build can state, `commit`: a source run states none, and `devhub --version`
says so.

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

# What every program DevHub builds is built for: the `LSMinimumSystemVersion` of
# the pinned Electron. Not what DevHub is offered for: that is a later one, the
# macOS it is built and tested on (`distribution/INSTALL.md`).
DARWIN_MINIMUM_VERSION = PRODUCT["darwinMinimumVersion"]

# rg is bundled for every target DevHub is built for, so its pins are the list
# (`apps/desktop/scripts/targets.mjs` reads the same).
TARGETS = tuple(PRODUCT["rgDownloadUrls"])
HOST_TARGETS = tuple(target for target in TARGETS if target.startswith("linux-"))


def host_target() -> str:
	os_name = {"darwin": "darwin", "linux": "linux"}.get(platform.system().lower())
	arch = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64"}.get(platform.machine())
	if os_name is None or arch is None:
		raise SystemExit(f"DevHub is not built for this machine: {platform.system()} {platform.machine()}")
	return f"{os_name}-{arch}"


def npm_electron(desktop: Path) -> Path:
	"""Asking for it downloads npm's Electron the first time."""
	return Path(
		subprocess.run(
			[str(desktop / "scripts" / "electron-path.sh")],
			check=True,
			capture_output=True,
			text=True,
		).stdout.strip()
	)


def devhub_cache(name: str) -> Path:
	base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
	return Path(base) / "devhub" / name


def pinned_clone(repository: str, tag: str, commit: str, into: Path) -> Path:
	"""Upstream may move a tag."""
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
	"""Fails only in a checkout with no commits at all: a build that cannot say
	which source it came from is not one worth shipping.
	"""
	return head_of(REPO_ROOT)


def devhub_version() -> str:
	return json.loads((DESKTOP_DIR / "package.json").read_text())["version"]


def packaged_product() -> dict[str, object]:
	return {**PRODUCT, "commit": devhub_commit()}


def main() -> int:
	json.dump(packaged_product(), sys.stdout, indent="\t")
	sys.stdout.write("\n")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
