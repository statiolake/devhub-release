#!/usr/bin/env python3
"""The product facts the app reads, and what a packaged build adds to them."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

from product_metadata import PRODUCT, devhub_cache, packaged_product  # noqa: E402


class Product(unittest.TestCase):
	def test_names_devhub(self) -> None:
		self.assertEqual(PRODUCT["nameShort"], "DevHub")
		self.assertEqual(PRODUCT["darwinBundleIdentifier"], "net.statiolake.devhub")

	def test_states_no_build_of_its_own(self) -> None:
		# Only a packaged app says which commit it is; a source run says it has none.
		self.assertNotIn("commit", PRODUCT)
		self.assertNotIn("version", PRODUCT)

	def test_says_nothing_of_vs_code(self) -> None:
		for key in ("extensionsGallery", "serverApplicationName", "serverCommit", "serverIdentity"):
			self.assertNotIn(key, PRODUCT)


class PackagedProduct(unittest.TestCase):
	def test_adds_the_commit(self) -> None:
		packaged = packaged_product()
		self.assertTrue(re.fullmatch(r"[0-9a-f]{40}", str(packaged["commit"])))
		self.assertEqual(packaged["nameShort"], PRODUCT["nameShort"])


class Cache(unittest.TestCase):
	def test_is_one_folder_in_python_in_node_and_in_the_shell(self) -> None:
		root = Path(__file__).resolve().parent.parent
		module = root / "apps/desktop/scripts/devhubCache.mjs"
		line = re.search(r"^DEVHUB_CACHE=.*$", (root / "scripts/test-local.sh").read_text(), re.M)
		assert line is not None
		for said in ({}, {"XDG_CACHE_HOME": "/elsewhere/cache"}):
			with mock.patch.dict(os.environ, {"HOME": "/home/user", **said}):
				if not said:
					os.environ.pop("XDG_CACHE_HOME", None)
				kept = str(devhub_cache("x"))
				node = f"import {{ devhubCache }} from {json.dumps(module.as_uri())}; console.log(devhubCache('x'))"
				for command in (["node", "--input-type=module", "-e", node], ["sh", "-c", f'{line[0]}; echo "$DEVHUB_CACHE/x"']):
					self.assertEqual(subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip(), kept)


if __name__ == "__main__":
	unittest.main()
