#!/usr/bin/env python3
"""What DevHub redistributes is named, with its licence text (scripts/third_party.py).

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import build_bash
import build_openssh
import build_tmux
import third_party
from third_party import (
	LICENSES_DIR,
	NOTICE_FILE,
	NPM_PACKAGES_FILE,
	TOOL_LICENCES,
	_go_requires,
	bundle_faults,
	render_notice,
)

# What `write_licenses` puts in `licenses/` besides `distribution/licenses/`.
WRITTEN_AT_PACKAGING = {
	"DevHub-MIT.txt",
	"Electron-MIT.txt",
	"Chromium-LICENSES.html",
	NPM_PACKAGES_FILE,
	NOTICE_FILE.name,
}


class Notice(unittest.TestCase):
	def test_is_what_the_pins_render(self) -> None:
		self.assertEqual(
			NOTICE_FILE.read_text(),
			render_notice(),
			"distribution/THIRD-PARTY-NOTICES.txt is stale: run scripts/third_party.py --write",
		)

	def test_names_every_tool_source_with_a_licence(self) -> None:
		for source in (*build_tmux.SOURCES, *build_bash.SOURCES, *build_openssh.SOURCES):
			self.assertIn(source.name, TOOL_LICENCES, f"{source.name} has no licence in third_party.py")
			self.assertIn(f"* {source.name} {source.version} ", NOTICE_FILE.read_text())

	def test_alpines_gcc_source_is_the_one_its_shipped_packages_were_built_from(self) -> None:
		for libraries in third_party.PRODUCT["nodeMuslLibraries"].values():
			for library in libraries:
				self.assertTrue(
					library["url"].endswith(f"-{third_party.ALPINE_GCC_PACKAGE}.apk"),
					f"{library['url']} is not {third_party.ALPINE_GCC_PACKAGE}: move ALPINE_GCC_PACKAGE, ALPINE_GCC and "
					"ALPINE_APORTS_COMMIT (the .apk's .PKGINFO states its commit) in third_party.py with it",
				)
		self.assertEqual(third_party.ALPINE_GCC_PACKAGE.rsplit("-r", 1)[0], third_party.ALPINE_GCC.version)
		self.assertIn(f"/gcc-{third_party.ALPINE_GCC.version}.tar.xz", third_party.ALPINE_GCC.url)

	def test_names_no_vs_code_era_component(self) -> None:
		for gone in ("Code - OSS", "Tauri", "Neovim", "vscode` submodule"):
			self.assertNotIn(gone, NOTICE_FILE.read_text())

	def test_every_licence_file_it_names_is_shipped_and_every_one_shipped_is_named(self) -> None:
		named = set(re.findall(r"`licenses/([^`]+)`", NOTICE_FILE.read_text()))
		committed = {path.name for path in LICENSES_DIR.glob("*.txt")}
		self.assertEqual(named - committed - WRITTEN_AT_PACKAGING, set(), "named but neither committed nor written")
		self.assertEqual(committed - named, set(), "in distribution/licenses but not named by the notice")

	def test_reads_go_mod_requires(self) -> None:
		self.assertEqual(_go_requires("module m\n\ngo 1.24\n"), [])
		self.assertEqual(
			_go_requires("module m\nrequire a.example/x v1.0.0\nrequire (\n\tb.example/y v2.0.0 // indirect\n)\n"),
			["a.example/x v1.0.0", "b.example/y v2.0.0"],
		)


@unittest.skipUnless((third_party.DESKTOP_DIR / "node_modules").is_dir(), "apps/desktop is not installed")
class NpmPackages(unittest.TestCase):
	def test_every_package_states_a_licence(self) -> None:
		packages = third_party.npm_packages()
		names = {package.name for package in packages}
		for dependency in third_party.DESKTOP_MANIFEST["dependencies"]:
			self.assertIn(dependency, names)
		for package in packages:
			self.assertTrue(
				package.texts or package.declared != "not stated",
				f"{package.name} {package.version} ships no licence file and states none",
			)

	def test_says_no_build_machine_path(self) -> None:
		text = third_party.render_npm_packages(third_party.npm_packages())
		self.assertNotIn(str(third_party.REPO_ROOT), text)
		self.assertNotIn("/.pnpm/", text)


class BundleFaults(unittest.TestCase):
	"""Read from the bundle: what ships without a text or an entry is named."""

	def bundle(self, root: Path) -> Path:
		resources = root / "Resources"
		(resources / "licenses").mkdir(parents=True)
		(resources / "licenses" / NOTICE_FILE.name).write_text(
			"* tmux 1 — ISC.\n  Licence text: `app/out/tmux/licenses/tmux.txt`.\n"
		)
		(resources / "licenses" / NPM_PACKAGES_FILE).write_text("npm\n\nleft-pad 1.0.0 (MIT)\n")
		tool = resources / "app" / "out" / "tmux" / "licenses"
		tool.mkdir(parents=True)
		(tool / "tmux.txt").write_text("ISC")
		package = resources / "app" / "node_modules" / "left-pad"
		package.mkdir(parents=True)
		(package / "package.json").write_text(json.dumps({"name": "left-pad", "version": "1.0.0"}))
		return resources

	def test_a_bundle_whose_parts_are_all_named_has_none(self) -> None:
		with tempfile.TemporaryDirectory() as scratch:
			faults = [f for f in bundle_faults(self.bundle(Path(scratch))) if "ships no licence text" not in f]
			self.assertEqual(faults, [])

	def test_names_a_package_the_npm_file_does_not_list(self) -> None:
		with tempfile.TemporaryDirectory() as scratch:
			resources = self.bundle(Path(scratch))
			extra = resources / "app" / "node_modules" / "@scope" / "other"
			extra.mkdir(parents=True)
			(extra / "package.json").write_text(json.dumps({"name": "@scope/other", "version": "2.0.0"}))
			self.assertIn(
				f"node_modules/@scope/other 2.0.0 ships but licenses/{NPM_PACKAGES_FILE} does not list it",
				bundle_faults(resources),
			)

	def test_names_a_tool_text_the_notice_does_not(self) -> None:
		with tempfile.TemporaryDirectory() as scratch:
			resources = self.bundle(Path(scratch))
			(resources / "app" / "out" / "tmux" / "licenses" / "extra.txt").write_text("x")
			self.assertIn(
				"app/out/tmux/licenses/extra.txt ships but THIRD-PARTY-NOTICES.txt does not name it",
				bundle_faults(resources),
			)

	def test_names_a_text_the_notice_names_but_the_bundle_lacks(self) -> None:
		with tempfile.TemporaryDirectory() as scratch:
			resources = self.bundle(Path(scratch))
			(resources / "app" / "out" / "tmux" / "licenses" / "tmux.txt").unlink()
			(resources / "app" / "out" / "tmux" / "licenses" / "other.txt").write_text("x")
			self.assertIn(
				"THIRD-PARTY-NOTICES.txt names app/out/tmux/licenses/tmux.txt, which the bundle does not carry",
				bundle_faults(resources),
			)


class Sources(unittest.TestCase):
	"""What a nightly release attaches: every pinned source, the patches, the scripts."""

	def test_collects_every_pin_and_patch_with_the_build_scripts(self) -> None:
		def fetch(source, cache: Path) -> Path:
			cache.mkdir(parents=True, exist_ok=True)
			(cache / source.archive).write_text(source.sha256)
			return cache / source.archive

		fetched = []

		def run(argv, **kwargs):
			if "fetch" in argv:
				fetched.append(argv[-2])
			if "rev-parse" in argv:
				return mock.Mock(stdout={
					third_party.build_whisper.WHISPER_CPP_REPOSITORY: third_party.build_whisper.WHISPER_CPP_COMMIT,
					third_party.ALPINE_APORTS_REPOSITORY: third_party.ALPINE_APORTS_COMMIT,
				}[fetched[-1]] + "\n")
			if "archive" in argv:
				Path(argv[argv.index("-o") + 1]).write_text("archive")
			return mock.Mock(stdout="")

		with tempfile.TemporaryDirectory() as scratch, mock.patch.object(
			third_party, "fetch", fetch
		), mock.patch.object(third_party.subprocess, "run", run):
			out = Path(scratch) / "sources"
			third_party.collect_sources(out)
			listed = (out / "SOURCES.txt").read_text()
			for source in (*build_tmux.SOURCES, *build_bash.SOURCES, *build_bash.PATCHES, *build_openssh.SOURCES, third_party.ALPINE_GCC):
				self.assertIn(source.sha256, listed)
			self.assertIn(third_party.ALPINE_APORTS_COMMIT, listed)
			self.assertTrue(any((out / "gcc").glob("alpine-aports-gcc-*.tar.gz")))
			for name in build_tmux.TMUX_PATCHES:
				self.assertTrue((out / "tmux" / "patches" / name).is_file())
			for script in ("build_bash.py", "build_recipe.py", "build_sources.py", "build_tools.py"):
				self.assertTrue((out / "build-scripts" / script).is_file())
			copied = {path.stem for path in (out / "build-scripts").glob("*.py")}
			for path in (out / "build-scripts").glob("*.py"):
				imported = set(re.findall(r"^\s*(?:from|import) (\w+)", path.read_text(), re.M))
				ours = {name for name in imported if (third_party.REPO_ROOT / "scripts" / f"{name}.py").is_file()}
				self.assertEqual(ours - copied, set(), f"{path.name} imports what is not beside it")
			self.assertFalse((out / "build-scripts" / "build_bash_test.py").exists())
			self.assertTrue(any((out / "whisper.cpp").glob("whisper.cpp-*.tar.gz")))
			third_party.pack(out, Path(scratch) / third_party.SOURCES_ASSET)
			self.assertTrue((Path(scratch) / third_party.SOURCES_ASSET).is_file())

	def test_refuses_a_ref_that_is_not_the_pinned_commit(self) -> None:
		with tempfile.TemporaryDirectory() as scratch, mock.patch.object(
			third_party.subprocess, "run", return_value=mock.Mock(stdout="moved\n")
		), self.assertRaisesRegex(SystemExit, "is moved upstream, not the pinned abc"):
			third_party._archive_commit("https://example.com/r", "v1", "abc", "", "r", Path(scratch) / "r.tar.gz")


if __name__ == "__main__":
	unittest.main()
