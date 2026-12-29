#!/usr/bin/env python3
"""Assemble a runnable DevHub.app for macOS Apple Silicon.

A source run (apps/desktop/scripts/dev.sh) and the packaged app run the same
thing: npm's Electron at the version apps/desktop/package.json pins, loading
`apps/desktop` — `out/bundle/main.js` (the Node-side processes as bundles,
apps/desktop/scripts/build-main-bundles.mjs, beside the module tree tsc
emitted) and the pages Vite built. Packaging copies that output into the bundle
as it is; nothing is bundled again and nothing is archived, so there is one
layout to reason about and Node's own resolver finds every dependency in every
process.

    DevHub.app/Contents/
      MacOS/DevHub                  npm's Electron, renamed
      Frameworks/DevHub Helper*.app renamed with it — Electron finds its child
                                    processes by the main bundle's name
      Info.plist                    DevHub's names, version, document types, devhub: links
                                    (scripts/darwin_bundle.py)
      Resources/DevHub.icns
      Resources/licenses/           DevHub's, Electron's, the third parties'
      Resources/whisper/            the speech recogniser's programs the GUI
                                    Agent composer dictates with
                                    (build_whisper.py); not its model, which
                                    the app downloads when voice input is
                                    turned on
      Resources/app/                what Electron loads (`APP_ROOT`)
        package.json                "main": "out/bundle/main.js"
        product.json                apps/desktop/product.json + commit
        out/  dist/                 apps/desktop's build, minus its tests
        node_modules/               what `out/` imports, resolved by Node from
                                    apps/desktop and copied as real files —
                                    node-pty with this platform's prebuild only

`out/vt/ghostty-vt.wasm` (libghostty-vt, the control-mode terminal's engine),
`out/native/` (DevHub's helpers), `out/bash/` (the bash Claude Agents run
in), `out/rg/` (the ripgrep the Editor's search runs), `out/tmux/` (the tmux
DevHub runs), `out/openssh/` (the ssh every SSH Workspace runs) and
`out/host-tools/` (every Linux host's tools, as tarballs) travel inside
`out/`. `build:binaries` (`apps/desktop/scripts/fetch-binaries.mjs`) puts
the bash, ripgrep, tmux, OpenSSH and host tools there, from the published tools
release and ripgrep's own.

Usage:
    scripts/package-nightly.py [--out-dir DIR] [--zip] [--zip-name NAME]
                               [--zip-level 0-9|ditto]
                               [--whisper-dir DIR | --without-whisper]
    scripts/package-nightly.py --layout-only DIR

`--layout-only DIR` writes only `Resources/app` (into DIR), on any platform:
it is how the packaged layout is checked on Linux
(scripts/smoke_packaged_app.py). Everything else needs macOS.

Requires a built `apps/desktop` (`pnpm run build:packages`). The result is
signed ad hoc, which is the minimum macOS accepts for a modified bundle on
Apple Silicon; it is not notarized.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path

import app_zip  # noqa: E402
import third_party  # noqa: E402
from build_whisper import (  # noqa: E402
	PROGRAMS as WHISPER_PROGRAMS,
	DEFAULT_OUT_DIR as WHISPER_BUILD_DIR,
	bundled_files as whisper_bundled_files,
	ensure as ensure_whisper,
	install_problems as whisper_install_problems,
)
from built_app import (  # noqa: E402
	OWN_TOOLS,
	bundled_app,
	built_outputs,
	built_part,
	cli_directory,
	host_tools_directory,
	speech_directory,
	tool_directory,
	tool_programs,
	version_problem,
)
from made_folder import emptied  # noqa: E402
from product_metadata import (  # noqa: E402
	DESKTOP_DIR,
	REPO_ROOT,
	devhub_commit,
	devhub_version,
	packaged_product,
	host_target,
)


def fail(message: str) -> "None":
	print(f"error: {message}", file=sys.stderr)
	raise SystemExit(1)


def run(argv: list[str], **kwargs) -> subprocess.CompletedProcess:
	print(f"    $ {' '.join(argv)}")
	return subprocess.run(argv, check=True, **kwargs)


def step(message: str) -> None:
	print(f"\n==> {message}")


# --- inputs ----------------------------------------------------------------


def _newest_mtime(root: Path) -> float:
	newest = 0.0
	for path in root.rglob("*"):
		if path.is_file():
			newest = max(newest, path.stat().st_mtime)
	return newest


def check_inputs() -> None:
	"""A built apps/desktop, and not one older than its sources.

	`out/` and `dist/` are copied verbatim; nothing here rebuilds them. So an
	edit that was never compiled would ship as the *previous* compile, and
	nothing about the result would say so. Nor is anything filtered out of
	them: apps/desktop's `build` deletes both before it compiles (its `clean`
	script), so they hold what the current sources emit and nothing a source
	since deleted left behind — which the dependency scan below would
	otherwise read, and fail on, as if it were live code.
	"""
	for required in (
		*built_outputs(DESKTOP_DIR),
		*(program for tool in OWN_TOOLS for program in tool_programs(DESKTOP_DIR, tool)),
		cli_directory(DESKTOP_DIR) / "SHA256SUMS",
		host_tools_directory(DESKTOP_DIR) / "manifest.json",
	):
		if not required.exists():
			fail(f"missing {required}\n       produce it with: pnpm run build:packages")
	# This machine's tools and the pinned ones: a tree fetched for another
	# platform does not run, and one from before a bump says another version.
	for tool in OWN_TOOLS:
		problem = version_problem(DESKTOP_DIR, tool)
		if problem is not None:
			fail(f"{problem}\n       fetch this machine's with: pnpm --filter @devhub/desktop build:binaries")
	if _newest_mtime(REPO_ROOT / "cli") > _newest_mtime(cli_directory(DESKTOP_DIR)):
		fail(
			f"{cli_directory(DESKTOP_DIR)} is older than {REPO_ROOT / 'cli'}\n"
			"       it would ship the previous devhub command — rebuild with: pnpm run build:packages"
		)
	for built in (DESKTOP_DIR / "out", DESKTOP_DIR / "dist"):
		if _newest_mtime(DESKTOP_DIR / "src") > _newest_mtime(built):
			fail(
				f"{built} is older than {DESKTOP_DIR / 'src'}\n"
				"       it would ship the previous compile — rebuild with: pnpm run build:packages"
			)


# --- the main process's dependencies ---------------------------------------

# Node's builtins and Electron's: never copied.
NOT_A_DEPENDENCY = {"electron", "original-fs"}

# What the compiled tree imports, according to a parser rather than a pattern:
# TypeScript's own module scanner reads static imports, dynamic `import()`,
# re-exports and `require`, and knows code from the comments around it.
SCAN_HELPER = """
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const [base, root] = process.argv.slice(1);
const ts = createRequire(path.join(base, 'resolve.js'))('typescript');

const specifiers = new Set();
(function walk(directory) {
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			walk(full);
		} else if (entry.name.endsWith('.js')) {
			const source = fs.readFileSync(full, 'utf8');
			for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
				specifiers.add(fileName);
			}
		}
	}
})(root);
console.log(JSON.stringify([...specifiers].sort()));
"""


def package_name(specifier: str) -> str | None:
	"""The package a bare specifier names, or None for a relative or builtin one."""
	if specifier.startswith((".", "/", "node:")):
		return None
	parts = specifier.split("/")
	name = "/".join(parts[:2]) if specifier.startswith("@") else parts[0]
	return None if name in NOT_A_DEPENDENCY else name


def main_process_dependencies(out_dir: Path) -> dict[str, Path]:
	"""Every npm package the compiled tree imports, with its own dependencies."""
	scan = subprocess.run(
		["node", "-e", SCAN_HELPER, str(DESKTOP_DIR), str(out_dir)],
		cwd=DESKTOP_DIR, capture_output=True, text=True,
	)
	if scan.returncode != 0:
		fail(f"could not read the main process's imports:\n{scan.stderr}")
	names = sorted(
		{name for name in map(package_name, json.loads(scan.stdout)) if name is not None}
		- set(sys.builtin_module_names)
		- NODE_BUILTINS
	)
	return one_directory_each(third_party.npm_closure(names))


def one_directory_each(closure: list[dict]) -> dict[str, Path]:
	"""Where each package of `closure` is, or a refusal: the bundle's `node_modules` is flat, with room for one version of a name."""
	found: dict[str, Path] = {}
	for package in closure:
		name, directory = package["name"], Path(package["directory"])
		if name in found:
			fail(f"two versions of {name}: {found[name]} and {directory}")
		found[name] = directory
	return found


# Node's builtin modules imported without `node:` (`fs`, `path`, …).
NODE_BUILTINS = set(
	json.loads(
		subprocess.run(
			["node", "-p", "JSON.stringify(require('node:module').builtinModules)"],
			capture_output=True, text=True, check=True,
		).stdout
	)
)


# --- copying ---------------------------------------------------------------


# Test support is told by its name (`src/model/testSupport.testKit.ts`). It
# imports the test runner, which must not come along as a dependency.
TEST_SUPPORT = re.compile(r"\.(?:test|testKit|suite|fixture)\.(?:js|d\.ts)$")


def ignore_tests(directory: str, names: list[str]) -> set[str]:
	"""Everything a running app never reads: tests, and nested installs."""
	drop = {n for n in names if TEST_SUPPORT.search(n) or n.endswith(".map")}
	# The bundles' source maps are what keeps a packaged app's stacks readable
	# (apps/desktop/scripts/build-main-bundles.mjs).
	if Path(directory).parent == built_part(DESKTOP_DIR, "bundles"):
		drop = {n for n in drop if not n.endswith(".js.map")}
	drop |= {n for n in names if n in ("test", "tests", "node_modules", ".git")}
	# What the Electron suites compile for themselves (out/test-terminal,
	# out/test-browser, ...), left beside a build they did not empty.
	if Path(directory).name == "out":
		drop |= {n for n in names if n.startswith("test-")}
	return drop


def ignore_other_platforms(platform: str):
	"""node-pty ships a prebuild per platform; the app carries its own only."""

	def ignore(directory: str, names: list[str]) -> set[str]:
		drop = ignore_tests(directory, names)
		if Path(directory).name == "prebuilds":
			drop |= {n for n in names if n != platform}
		# node-pty's sources, its build scripts and its Windows halves.
		if Path(directory).name == "node-pty":
			drop |= {n for n in names if n in ("src", "scripts", "third_party", "deps", "binding.gyp", "typings")}
		return drop

	return ignore


def copy_tree(source: Path, target: Path, ignore=None) -> None:
	target.parent.mkdir(parents=True, exist_ok=True)
	shutil.copytree(source, target, symlinks=False, ignore=ignore, dirs_exist_ok=True)


def directory_size(root: Path) -> int:
	return sum(p.stat().st_size for p in root.rglob("*") if p.is_file() and not p.is_symlink())


# What `assemble_app_directory` puts in a `Resources/app`.
APP_DIRECTORY = frozenset({"out", "dist", "package.json", "product.json", "node_modules"})


def assemble_app_directory(resources: Path, platform: str) -> None:
	"""`Resources/app`: the build, its metadata, and its dependencies."""
	emptied(resources, APP_DIRECTORY)

	step("DevHub's own code")
	copy_tree(DESKTOP_DIR / "out", resources / "out", ignore=ignore_tests)
	copy_tree(DESKTOP_DIR / "dist", resources / "dist")
	manifest = json.loads((DESKTOP_DIR / "package.json").read_text())
	(resources / "package.json").write_text(
		json.dumps(
			{
				"name": "devhub",
				"version": devhub_version(),
				"private": True,
				"type": manifest.get("type", "module"),
				"main": manifest["main"],
			},
			indent="\t",
		)
		+ "\n"
	)
	(resources / "product.json").write_text(json.dumps(packaged_product(), indent="\t") + "\n")
	print(f"    {directory_size(resources) / 1e6:.0f} MB")

	step("the main process's dependencies")
	ignore = ignore_other_platforms(platform)
	dependencies = main_process_dependencies(resources / "out")
	for name, source in dependencies.items():
		print(f"    {name}")
		copy_tree(source, resources / "node_modules" / name, ignore=ignore)
	print(f"    {directory_size(resources / 'node_modules') / 1e6:.0f} MB")


# --- the bundle ------------------------------------------------------------


def write_licenses(app: Path, electron_dir: Path) -> None:
	"""`Resources/licenses`: every licence text THIRD-PARTY-NOTICES.txt names
	there (scripts/third_party.py), the npm packages' read from what
	`Resources/app` carries, so it comes after `assemble_app_directory`."""
	third_party.write_licenses(app / "Contents" / "Resources", electron_dir)


def bundle_whisper(app: Path, whisper_dir: Path) -> None:
	"""Put the speech recogniser's programs in the app, or refuse to package.

	Not a model: voice input downloads the one it reads when the person turns
	it on (`src/main/voice/voiceSetup.ts`), so a development model in
	`whisper_dir` (`build_whisper.py --model`) is left where it is."""
	problems = whisper_install_problems(whisper_dir)
	if problems:
		fail(
			"the speech recogniser is not ready to bundle:\n  "
			+ "\n  ".join(problems)
			+ "\nBuild it with scripts/build_whisper.py, or pass --without-whisper "
			"for a bundle whose composer has no voice input."
		)
	target = speech_directory(app)
	shutil.rmtree(target, ignore_errors=True)
	target.mkdir(parents=True)
	for source in whisper_bundled_files(whisper_dir):
		shutil.copy2(source, target / source.name)
	# A Mach-O under Resources is sealed as a resource by the bundle's
	# signature, not signed as code, and Apple Silicon kills an arm64 program
	# with no signature of its own the moment it is spawned.
	for _, program in WHISPER_PROGRAMS:
		run(["codesign", "--force", "--sign", "-", str(target / program)])
	print(f"    {directory_size(target) / 1e6:.0f} MB")


def sign_tool(app: Path, tool: str) -> None:
	"""Give a tool's programs an ad-hoc code signature of their own.

	A Mach-O under Resources is only sealed as a resource by the bundle's
	signature, and Apple Silicon kills an arm64 program with no code signature
	of its own when it is spawned. Signed here, each runs; a file changed
	after signing is killed at its first run, which DevHub reports as the tool
	not starting (for its ssh, `main/runtime/sshClient.ts`)."""
	app_dir = bundled_app(app)
	for program in tool_programs(app_dir, tool):
		run(["codesign", "--force", "--sign", "-", str(program)])
	print(f"    {directory_size(tool_directory(app_dir, tool)) / 1e6:.1f} MB")


def nightly_plist(version: str, day: str, commit: str) -> dict[str, object]:
	"""What only the packaged bundle's Info.plist says: which build this is, and
	that `devhub:` links open it (`darwin_bundle.url_types`; a source run's
	bundle does not claim them)."""
	from darwin_bundle import url_types

	return {
		"CFBundleVersion": f"{version}.{day}+{commit[:10]}",
		"CFBundleURLTypes": url_types(),
	}


# --- entry point -----------------------------------------------------------


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--out-dir", default=str(REPO_ROOT / "dist"), help="where DevHub.app is written")
	parser.add_argument("--zip", action="store_true", help="also produce a zip")
	parser.add_argument("--zip-name", default=None, help="the zip's file name")
	parser.add_argument(
		"--zip-level",
		default=os.environ.get("DEVHUB_ZIP_LEVEL", "1"),
		help="deflate level 0-9 (0 stores) or 'ditto' for ditto's default (env DEVHUB_ZIP_LEVEL)",
	)
	parser.add_argument(
		"--whisper-dir",
		default=str(WHISPER_BUILD_DIR),
		help="where scripts/build_whisper.py left the speech recogniser (built there if missing)",
	)
	parser.add_argument(
		"--without-whisper",
		action="store_true",
		help="package without it — a composer with no voice input; CI's check build only",
	)
	parser.add_argument(
		"--layout-only",
		metavar="DIR",
		help="write only Resources/app into DIR, on any platform, and stop",
	)
	args = parser.parse_args()

	if args.layout_only:
		check_inputs()
		assemble_app_directory(Path(args.layout_only).resolve(), host_target())
		print("\nlaid out.")
		return 0

	if sys.platform != "darwin":
		fail("this packages a macOS app bundle and only runs on macOS (--layout-only runs anywhere)")

	from darwin_bundle import APP_NAME, base_app, rebrand, sign

	if not args.without_whisper:
		# Before the long steps: the first build on a Mac compiles whisper.cpp,
		# cached under ~/.cache/devhub/whisper. No model is downloaded.
		step("speech recogniser")
		if ensure_whisper(Path(args.whisper_dir).resolve()) != 0:
			return 1

	step("inputs")
	check_inputs()
	version = devhub_version()
	print(f"    DevHub {version}")

	out_dir = Path(args.out_dir).resolve()
	app = out_dir / f"{APP_NAME}.app"
	base = base_app()
	step(f"base bundle {base} -> {app}")
	shutil.rmtree(app, ignore_errors=True)
	out_dir.mkdir(parents=True, exist_ok=True)
	# ditto, not copytree: the Electron bundle is full of framework symlinks and
	# signed binaries, and ditto is the only copier macOS guarantees for those.
	run(["ditto", str(base), str(app)])
	# Electron's own sample app, which an app with Resources/app never loads.
	(app / "Contents" / "Resources" / "default_app.asar").unlink(missing_ok=True)

	step("bundle identity")
	rebrand(app, nightly_plist(version, f"{date.today():%Y%m%d}", devhub_commit()))
	assemble_app_directory(bundled_app(app), host_target())
	write_licenses(app, base.parent)

	step("speech recogniser")
	if args.without_whisper:
		print("    none: --without-whisper (this bundle's composer takes no dictation)")
	else:
		bundle_whisper(app, Path(args.whisper_dir).resolve())

	for tool in OWN_TOOLS:
		step(tool)
		sign_tool(app, tool)

	step("ad-hoc signature")
	# Ad hoc is not notarisation: the first launch of a downloaded zip still
	# needs `xattr -dr com.apple.quarantine`.
	sign(app)
	print(f"\n    {app}  {directory_size(app) / 1e6:.0f} MB")

	# Packaging does not start the app it made: scripts/smoke_packaged_app.py
	# does, and CI runs it against this bundle.

	if args.zip:
		# The same name every build: the nightly release's asset, which
		# `releases/latest/download/<name>` serves. Which build it is, the
		# bundle says (its version and commit).
		name = args.zip_name or f"{APP_NAME}-darwin-arm64.zip"
		archive = out_dir / name
		archive.unlink(missing_ok=True)
		step(f"zip -> {archive}")
		try:
			argv, cwd = app_zip.zip_command(app, archive, args.zip_level)
		except ValueError as error:
			fail(str(error))
		run(argv, cwd=cwd)
		print(f"\n    {archive}  {archive.stat().st_size / 1e6:.0f} MB")

	print("\npackaged.")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
