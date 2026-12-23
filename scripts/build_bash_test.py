#!/usr/bin/env python3
"""The bash build's pins and command lines.

The flags that make the binary static and keep the build machine's libraries
out of it are each one line that is easy to lose. What performs them, and the
tarball they make, is `build_recipe_test.py`'s.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import re
import unittest

from build_bash import BASH, PATCHES, SOURCES, VERSION, recipe
from build_recipe import Answers, Configure, Run


class Pins(unittest.TestCase):
	def test_every_download_states_a_sha256_and_is_https(self) -> None:
		for pinned in (*SOURCES, *PATCHES):
			with self.subTest(archive=pinned.archive):
				self.assertRegex(pinned.sha256, r"^[0-9a-f]{64}$")
				self.assertTrue(pinned.url.startswith("https://"), pinned.url)
				self.assertTrue(pinned.url.endswith("/" + pinned.archive), pinned.url)

	def test_no_two_downloads_share_a_digest(self) -> None:
		digests = [pinned.sha256 for pinned in (*SOURCES, *PATCHES)]
		self.assertEqual(len(set(digests)), len(digests))

	def test_the_release_is_a_bash_release(self) -> None:
		self.assertEqual(BASH.unpacked, f"bash-{BASH.version}")
		self.assertIn(BASH.version, BASH.url)
		self.assertRegex(BASH.version, r"^\d+\.\d+$")

	def test_the_patches_are_every_level_in_order(self) -> None:
		# Each patch assumes the ones before it, and the count is the patch
		# level `bash --version` reports.
		self.assertEqual([patch.level for patch in PATCHES], list(range(1, len(PATCHES) + 1)))
		self.assertEqual(PATCHES[0].archive, "bash53-001")
		self.assertEqual(
			PATCHES[0].url, "https://ftp.gnu.org/gnu/bash/bash-5.3-patches/bash53-001"
		)

	def test_the_published_version_is_the_release_and_its_patch_level(self) -> None:
		self.assertEqual(VERSION, f"{BASH.version}.{len(PATCHES)}")


class Commands(unittest.TestCase):
	def configured(self, target: str) -> tuple[str, ...]:
		(argv,) = (step.argv for step in recipe(target).steps if isinstance(step, Configure))
		return argv

	def test_a_linux_build_is_static_without_bash_malloc_or_nls(self) -> None:
		argv = self.configured("linux-x64")
		self.assertIn("--enable-static-link", argv)
		# bash's own allocator is the part that does not build against musl.
		self.assertIn("--without-bash-malloc", argv)
		self.assertIn("--disable-nls", argv)

	def test_a_mac_build_is_not_static(self) -> None:
		self.assertNotIn("--enable-static-link", self.configured("darwin-arm64"))

	def test_the_machine_termcap_is_not_a_build_input(self) -> None:
		for target in ("linux-x64", "darwin-arm64"):
			self.assertEqual(recipe(target).environment["bash_cv_termcap_lib"], "gnutermcap")

	def test_darwin_termcap_defines_what_readline_leaves_to_it(self) -> None:
		# BC and UP are only declared by bash's termcap on Apple unless
		# `__private_extern__` is spelled away; the Linux build needs nothing.
		self.assertEqual(
			recipe("darwin-arm64").environment["CPPFLAGS"].split(), ["-I{prefix}/include", "-D__private_extern__="]
		)
		self.assertEqual(recipe("linux-x64").environment["CPPFLAGS"], "-I{prefix}/include")

	def test_every_patch_is_applied_once_in_order_from_the_tree_root(self) -> None:
		self.assertEqual(
			[step.argv for step in recipe("linux-x64").steps if isinstance(step, Run) and step.phase == "patch"],
			[("patch", "-p0", "--forward", "--batch", "-i", f"{{pinned}}/{patch.archive}") for patch in PATCHES],
		)

	def test_reads_the_patch_level_from_bash_version(self) -> None:
		expected, _ = (check.stdout for check in recipe("linux-x64").checks if isinstance(check, Answers))
		assert expected is not None
		line = f"GNU bash, version {VERSION}(1)-release (x86_64-pc-linux-musl)\nCopyright"
		self.assertTrue(re.fullmatch(expected, line, re.DOTALL))
		self.assertFalse(re.fullmatch(expected, line.replace(VERSION, f"{VERSION}1"), re.DOTALL))
		self.assertFalse(re.fullmatch(expected, line.replace(VERSION, "5.2.21"), re.DOTALL))


if __name__ == "__main__":
	unittest.main()
