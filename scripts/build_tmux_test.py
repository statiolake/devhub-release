#!/usr/bin/env python3
"""The tmux build's pins, patches and terminfo entries.

What its recipe does with them, and the tarball it makes, is
`build_recipe_test.py`'s.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import re
import unittest

from build_recipe import Replace, Run
from build_tmux import (
	LIBEVENT,
	NCURSES,
	NCURSES_FLAGS,
	SOURCES,
	TERMINFO_ENTRIES,
	TMUX,
	TMUX_PATCH_DIR,
	TMUX_PATCHES,
	VERSION,
	recipe,
)
from product_metadata import REPO_ROOT


class Pins(unittest.TestCase):
	"""Every source is fetched over the network and linked into a binary DevHub
	installs on other people's machines. A pin without a checksum is a promise
	the publisher never made."""

	def test_every_source_states_a_sha256(self) -> None:
		for source in SOURCES:
			with self.subTest(source=source.name):
				self.assertRegex(source.sha256, r"^[0-9a-f]{64}$")

	def test_every_source_is_fetched_over_https(self) -> None:
		for source in SOURCES:
			with self.subTest(source=source.name):
				self.assertTrue(source.url.startswith("https://"), source.url)

	def test_every_url_names_the_version_that_is_pinned(self) -> None:
		# A pin that says 3.7c beside a URL that fetches 3.6 is a build nobody
		# reads twice, and the tarball would be named after the version that
		# was not built.
		for source in SOURCES:
			with self.subTest(source=source.name):
				self.assertIn(source.version, source.url)
				self.assertEqual(source.unpacked, f"{source.name}-{source.version}")

	def test_the_release_is_a_stable_tmux(self) -> None:
		# 3.8-rc exists upstream and is marked prerelease; a candidate is not
		# something to install on someone's NAS.
		self.assertRegex(TMUX.version, r"^3\.\d+[a-z]?$")

	def test_the_dependencies_are_the_two_tmux_needs(self) -> None:
		self.assertEqual({s.name for s in SOURCES}, {"tmux", "libevent", "ncurses"})
		self.assertIs(SOURCES[0], NCURSES)  # built first: libevent and tmux link it
		self.assertIs(SOURCES[1], LIBEVENT)


class Patches(unittest.TestCase):
	"""The fixes DevHub carries on top of the release, and the version that says so."""

	def test_each_patch_is_an_upstream_commit_in_the_repository(self) -> None:
		for name in TMUX_PATCHES:
			with self.subTest(patch=name):
				self.assertRegex(name, r"^[0-9a-f]{8}-[a-z0-9-]+\.patch$")
				text = (TMUX_PATCH_DIR / name).read_text()
				# Named by the commit it is, so it is dropped when a release has it.
				self.assertRegex(text, rf"upstream commit {name[:8]}[0-9a-f]{{32}}")
		self.assertEqual(
			sorted(p.name for p in TMUX_PATCH_DIR.iterdir()), sorted(TMUX_PATCHES)
		)

	def test_a_patched_build_is_a_version_of_its_own(self) -> None:
		# A host keeps each version in its own directory; a patched build under
		# the release's name would leave a host on the build it already has.
		self.assertEqual(VERSION, f"{TMUX.version}+devhub.{len(TMUX_PATCHES)}")

	def test_the_patches_are_applied_in_order_with_no_fuzz_from_the_recipes_own_text(self) -> None:
		# The text is in the recipe, so a changed patch is another build.
		built = recipe("linux-x64")
		self.assertEqual(built.files, {name: (TMUX_PATCH_DIR / name).read_text() for name in TMUX_PATCHES})
		applied = [step.argv for step in built.steps if isinstance(step, Run) and step.phase == "patch"]
		self.assertEqual(
			applied,
			[("patch", "-p1", "--forward", "--batch", "--fuzz=0", "-i", f"{{files}}/{name}") for name in TMUX_PATCHES],
		)

	def test_the_binary_is_made_to_say_the_version(self) -> None:
		# `Replace` refuses a configure that does not set it exactly once.
		(replaced,) = (step for step in recipe("linux-x64").steps if isinstance(step, Replace))
		self.assertEqual(replaced.file, f"{{src}}/{TMUX.unpacked}/configure")
		self.assertEqual(replaced.old, f"\n VERSION='{TMUX.version}'\n")
		self.assertEqual(replaced.new, f"\n VERSION='{VERSION}'\n")


class TerminfoEntries(unittest.TestCase):
	def test_ships_what_tmux_sets_inside_its_own_panes(self) -> None:
		# tmux's `default-terminal` is one of these, and a pane whose TERM has
		# no entry loses colour and cursor keys without reporting anything.
		self.assertIn("tmux-256color", TERMINFO_ENTRIES)
		self.assertIn("screen-256color", TERMINFO_ENTRIES)

	def test_ships_what_a_client_attaches_with(self) -> None:
		pty = REPO_ROOT / "apps/desktop/src/main/terminal/pty.ts"
		(term,) = re.findall(r'^const CLIENT_TERM = "(.+)";$', pty.read_text(), re.M)
		self.assertIn(term, TERMINFO_ENTRIES)

	def test_the_build_never_installs_ncurses_own_database(self) -> None:
		# `make install` and `install.data` empty the default terminfo directory
		# first, and that is the one of the machine that builds.
		self.assertIn("--with-default-terminfo-dir=/usr/share/terminfo", NCURSES_FLAGS)
		(installed,) = (
			step.argv for step in recipe("linux-x64").steps if step.package == NCURSES.label and step.phase == "install"
		)
		self.assertEqual(installed, ("make", "install.libs", "install.includes", "install.progs"))

	def test_names_no_entry_twice(self) -> None:
		self.assertEqual(len(set(TERMINFO_ENTRIES)), len(TERMINFO_ENTRIES))


class Linking(unittest.TestCase):
	def test_only_linux_has_a_static_libc(self) -> None:
		for target, static in (("linux-x64", True), ("darwin-arm64", False)):
			with self.subTest(target=target):
				(configured,) = (
					step.argv for step in recipe(target).steps if step.package == TMUX.label and step.phase == "configure"
				)
				self.assertEqual("--enable-static" in configured, static)


if __name__ == "__main__":
	unittest.main()
