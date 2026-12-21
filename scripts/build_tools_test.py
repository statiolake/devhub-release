#!/usr/bin/env python3
"""DevHub's tools: their key, their tarball's layout, and the workflow that
builds them on CI.

`scripts/build_tools.py` builds the tarballs (or takes them from its cache,
by key), `apps/desktop/scripts/fetch-binaries.mjs` runs it for every target
the app carries, and `.github/workflows/tools.yml` builds each target on a
runner of its own and hands it to the jobs that build the app in the same
run. No release is published or asked.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path

import build_tools
from build_tools import (
	INPUTS,
	MODULES,
	TOOLS,
	assessment_hint,
	check_layout,
	input_files,
	pack,
	tarball_name,
	tool_key,
	tools_key,
	top_level_dir,
)
from build_tmux import TARGETS
from product_metadata import PRODUCT

REPO_ROOT = Path(__file__).resolve().parent.parent


class Pins(unittest.TestCase):
	def test_product_states_the_versions_the_scripts_build(self) -> None:
		for tool, version in TOOLS.items():
			with self.subTest(tool=tool):
				self.assertEqual(PRODUCT[f"{tool}Version"], version)

	def test_the_tools_have_no_version_of_their_own(self) -> None:
		# A build is named by its inputs' key, never by a release number.
		self.assertNotIn("toolsVersion", PRODUCT)
		self.assertNotIn("toolsDownloadVersion", PRODUCT)
		self.assertNotIn("toolsDownloadUrls", PRODUCT)
		self.assertNotIn("toolsDownloadSha256", PRODUCT)

	def test_the_app_build_builds_the_tools_and_asks_no_repository(self) -> None:
		# Each repository builds from its own tree alone (docs/release-mirror.md).
		fetch = (REPO_ROOT / "apps" / "desktop" / "scripts" / "fetch-binaries.mjs").read_text()
		self.assertIn('"build_tools.py"', fetch)
		self.assertIn('"--paths-file"', fetch)
		for asked in ("releases/download", "gh release", "git remote", "-release"):
			with self.subTest(asked=asked):
				self.assertNotIn(asked, fetch)
		self.assertFalse((REPO_ROOT / "apps" / "desktop" / "scripts" / "repository.mjs").exists())

	def test_the_only_upstream_binaries_pinned_are_rg_and_node(self) -> None:
		# Every binary DevHub carries is its own build (built with the app, not
		# pinned), but ripgrep,
		# which upstream publishes as exactly what DevHub needs: a static musl
		# build per Linux host, and this Mac's own; and Node, the hosts' only
		# (docs/bundled-binaries.md says which hosts its build starts on).
		pinned = {key[: -len("DownloadSha256")] for key in PRODUCT if key.endswith("DownloadSha256")}
		self.assertEqual(pinned, {"rg", "node"})
		located = {key[: -len("DownloadUrls")] for key in PRODUCT if key.endswith("DownloadUrls")}
		self.assertEqual(located, {"rg", "node"})

	def test_node_is_pinned_for_the_linux_hosts_only(self) -> None:
		# This Mac's Node is Electron's, run as Node: none is downloaded for it.
		# x64 glibc hosts are all given unofficial-builds' glibc-217 build (it
		# runs on every glibc from 2.17 and links libstdc++ in); arm64 glibc
		# is nodejs.org's (there is no arm64 glibc-217). Both architectures
		# have unofficial-builds' musl (runtime/nodeBuild.ts chooses on the host).
		version = PRODUCT["nodeVersion"]
		self.assertTrue(version)
		builds = {
			"linux-arm64": "https://nodejs.org/dist",
			"linux-x64-glibc-217": "https://unofficial-builds.nodejs.org/download/release",
			"linux-x64-musl": "https://unofficial-builds.nodejs.org/download/release",
			"linux-arm64-musl": "https://unofficial-builds.nodejs.org/download/release",
		}
		self.assertEqual(set(PRODUCT["nodeDownloadUrls"]), set(builds))
		self.assertEqual(set(PRODUCT["nodeDownloadSha256"]), set(builds))
		for target, url in PRODUCT["nodeDownloadUrls"].items():
			with self.subTest(target=target):
				self.assertEqual(url, f"{builds[target]}/v{version}/node-v{version}-{target}.tar.gz")
				self.assertRegex(PRODUCT["nodeDownloadSha256"][target], r"^[0-9a-f]{64}$")

	def test_a_musl_node_is_given_its_cpp_runtime_from_pinned_alpine_packages(self) -> None:
		# What each musl build links beyond musl (readelf -d: NEEDED), from one
		# Alpine release, pinned by URL and sha256.
		libraries = PRODUCT["nodeMuslLibraries"]
		self.assertEqual(set(libraries), {"linux-x64-musl", "linux-arm64-musl"})
		self.assertEqual(
			{target: sorted(entry["file"] for entry in entries) for target, entries in libraries.items()},
			{
				"linux-x64-musl": ["usr/lib/libgcc_s.so.1", "usr/lib/libstdc++.so.6"],
				"linux-arm64-musl": ["usr/lib/libgcc_s.so.1"],
			},
		)
		for target, entries in libraries.items():
			for entry in entries:
				with self.subTest(target=target, file=entry["file"]):
					self.assertRegex(
						entry["url"],
						r"^https://dl-cdn\.alpinelinux\.org/alpine/v3\.21/main/(x86_64|aarch64)/[^/]+\.apk$",
					)
					self.assertIn("/x86_64/" if target.startswith("linux-x64") else "/aarch64/", entry["url"])
					self.assertRegex(entry["sha256"], r"^[0-9a-f]{64}$")

	def test_rg_is_pinned_for_every_target_by_url_and_sha256(self) -> None:
		self.assertTrue(PRODUCT["rgVersion"])
		self.assertEqual(set(PRODUCT["rgDownloadUrls"]), set(TARGETS))
		self.assertEqual(set(PRODUCT["rgDownloadSha256"]), set(TARGETS))
		for target, url in PRODUCT["rgDownloadUrls"].items():
			with self.subTest(target=target):
				self.assertTrue(url.startswith("https://"), url)
				self.assertIn(PRODUCT["rgVersion"], url)
				self.assertTrue(url.endswith(".tar.gz"), url)
				self.assertRegex(PRODUCT["rgDownloadSha256"][target], r"^[0-9a-f]{64}$")

	def test_the_hosts_rg_is_the_static_musl_build(self) -> None:
		for target, url in PRODUCT["rgDownloadUrls"].items():
			if target.startswith("linux-"):
				with self.subTest(url=url):
					self.assertIn("-unknown-linux-musl.tar.gz", url)

	def test_nothing_is_a_template(self) -> None:
		# The app build reads one URL per platform; a `${...}` left in one would
		# be a 404 that names no reason.
		self.assertNotIn("${", json.dumps(PRODUCT))
		for key in PRODUCT:
			self.assertFalse(key.endswith("DownloadUrlTemplate"), key)


class Names(unittest.TestCase):
	def test_names(self) -> None:
		self.assertEqual(tarball_name("linux-x64", "0123abcd"), "devhub-tools-linux-x64-0123abcd.tar.gz")
		self.assertEqual(top_level_dir("linux-arm64"), "devhub-tools-linux-arm64")


class Key(unittest.TestCase):
	def test_is_the_digest_of_every_build_input(self) -> None:
		names = {path.relative_to(REPO_ROOT).as_posix() for path in input_files()}
		for script in ("build_tools.py", "build_tmux.py", "build_bash.py", "build_openssh.py", "check_baseline_cpu.py"):
			with self.subTest(script=script):
				self.assertIn(f"scripts/{script}", names)
		self.assertIn("scripts/tools-build.Dockerfile", names)
		patches = {path.name for path in (REPO_ROOT / "scripts" / "tmux-patches").glob("*.patch")}
		self.assertTrue(patches)
		for patch in patches:
			self.assertIn(f"scripts/tmux-patches/{patch}", names)
		self.assertIn("scripts/tmux-patches/*.patch", INPUTS["tmux"])

	def test_each_tool_is_keyed_by_what_its_build_reads(self) -> None:
		# A change to one tool's own script builds that tool again, and takes
		# the others from the cache; a change to what every tool reads builds all.
		self.assertEqual(set(MODULES), set(TOOLS))
		self.assertEqual(set(INPUTS), {"tools", "tarball", *TOOLS})
		shared = {path.relative_to(REPO_ROOT).as_posix() for path in input_files(("tools",))}
		self.assertIn("scripts/build_tmux.py", shared)
		self.assertIn("scripts/tools-build.Dockerfile", shared)
		for tool in TOOLS:
			with self.subTest(tool=tool):
				self.assertRegex(tool_key(tool), r"^[0-9a-f]{20}$")
				own = {path.relative_to(REPO_ROOT).as_posix() for path in input_files((tool,))}
				self.assertTrue(own)
				self.assertNotIn("scripts/build_tools.py", own | shared)
		self.assertEqual(len({tool_key(tool) for tool in TOOLS}), len(TOOLS))

	def test_is_stable_and_short(self) -> None:
		self.assertRegex(tools_key(), r"^[0-9a-f]{20}$")
		self.assertEqual(tools_key(), tools_key())

	def test_ci_keys_its_cache_on_it(self) -> None:
		workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()
		self.assertIn("scripts/build_tools.py --print-key", workflow)
		self.assertIn("actions/cache@", workflow)
		self.assertIn("~/.cache/devhub/tools", workflow)
		self.assertNotIn("hashFiles(", workflow)


class Assessment(unittest.TestCase):
	def test_a_slow_first_start_names_the_setting_that_stops_it(self) -> None:
		hint = assessment_hint((0.25, 0.004))
		assert hint is not None
		self.assertIn("Developer Tools", hint)
		self.assertIn("Privacy & Security", hint)
		self.assertIn("spctl developer-mode enable-terminal", hint)

	def test_says_nothing_when_a_new_program_starts_as_fast_as_an_old_one(self) -> None:
		self.assertIsNone(assessment_hint((0.006, 0.004)))
		self.assertIsNone(assessment_hint(None))


class Configure(unittest.TestCase):
	def test_answers_are_kept_only_for_autoconf_and_reused_when_they_hold(self) -> None:
		import os
		import subprocess
		from unittest import mock

		import build_tmux

		with tempfile.TemporaryDirectory() as directory:
			tree = Path(directory) / "pkg-1.0"
			tree.mkdir()
			store = Path(directory) / "store"
			script = tree / "configure"
			script.write_text(
				"#!/bin/sh\n# Generated by GNU Autoconf 2.72.\n"
				'for a; do case $a in --cache-file=*) f=${a#--cache-file=};; esac; done\n'
				'if [ -s "$f" ]; then echo reused >> "$0.runs"; else echo asked >> "$0.runs"; fi\n'
				'echo ac_cv_x=yes > "$f"\n'
			)
			script.chmod(0o755)
			env = dict(os.environ, CC="cc")
			with mock.patch.dict(os.environ, {build_tmux.CONFIGURE_CACHE_VARIABLE: str(store)}):
				build_tmux.configure(["./configure"], tree, env, ["a"])
				build_tmux.configure(["./configure"], tree, env, ["a"])
				build_tmux.configure(["./configure"], tree, dict(env, CFLAGS="-O0"), ["a"])
				# A library built before it into the prefix changed (LibreSSL, for OpenSSH).
				build_tmux.configure(["./configure"], tree, env, ["b"])
			self.assertEqual((tree / "configure.runs").read_text().split(), ["asked", "reused", "asked", "asked"])
			self.assertEqual(len(list(store.glob("pkg-1.0-*.cache"))), 3)

			# zlib's configure is not autoconf's, and refuses an option it does not know.
			script.write_text('#!/bin/sh\n[ $# -eq 0 ] || exit 1\n')
			with mock.patch.dict(os.environ, {build_tmux.CONFIGURE_CACHE_VARIABLE: str(store)}):
				build_tmux.configure(["./configure"], tree, env, ["a"])
			script.write_text("#!/bin/sh\nexit 3\n")
			with self.assertRaises(subprocess.CalledProcessError):
				build_tmux.configure(["./configure"], tree, env, ["a"])

	def test_make_jobs_is_the_share_build_tools_gives(self) -> None:
		import os
		from unittest import mock

		import build_tmux

		with mock.patch.dict(os.environ, {build_tmux.MAKE_JOBS_VARIABLE: "3"}):
			self.assertEqual(build_tmux.make_jobs(), 3)
		with mock.patch.dict(os.environ, {build_tmux.MAKE_JOBS_VARIABLE: ""}):
			self.assertEqual(build_tmux.make_jobs(), build_tmux.available_cpus())


class Layout(unittest.TestCase):
	def setUp(self) -> None:
		self.work = Path(tempfile.mkdtemp())

	def tool_tarball(self, tool: str) -> Path:
		path = self.work / f"devhub-{tool}-linux-x64-{TOOLS[tool]}.tar.gz"
		with tarfile.open(path, "w:gz") as archive:
			info = tarfile.TarInfo(f"devhub-{tool}-linux-x64/bin/{tool}")
			info.mode = 0o755
			archive.addfile(info, io.BytesIO(b""))
		return path

	def test_pack_writes_what_check_layout_and_the_app_read(self) -> None:
		built = {tool: self.tool_tarball(tool) for tool in TOOLS}
		tarball = pack("0123abcd", "linux-x64", built, self.work / "out")
		self.assertEqual(tarball.name, "devhub-tools-linux-x64-0123abcd.tar.gz")
		manifest = check_layout(tarball, "linux-x64", "0123abcd")
		self.assertEqual(manifest["key"], "0123abcd")
		self.assertEqual(manifest["platform"], "linux-x64")
		self.assertEqual(
			{tool: entry["file"] for tool, entry in manifest["tools"].items()},
			{tool: path.name for tool, path in built.items()},
		)

	def test_refuses_a_tool_tarball_that_is_not_what_tools_json_states(self) -> None:
		built = {tool: self.tool_tarball(tool) for tool in TOOLS}
		tarball = pack("0123abcd", "linux-x64", built, self.work / "out")
		with self.assertRaises(SystemExit):
			check_layout(tarball, "linux-x64", "another")
		with tarfile.open(tarball) as archive:
			members = [(m, archive.extractfile(m)) for m in archive.getmembers()]
			contents = {m.name: (m, f.read() if f else b"") for m, f in members}
		broken = self.work / "broken.tar.gz"
		with tarfile.open(broken, "w:gz") as archive:
			for name, (member, data) in contents.items():
				if name.endswith(".tar.gz") and "bash" in name:
					data = b"something else"
					member.size = len(data)
				archive.addfile(member, io.BytesIO(data))
		with self.assertRaises(SystemExit):
			check_layout(broken, "linux-x64", "0123abcd")


class Workflow(unittest.TestCase):
	"""The workflow that builds them on CI, read as text."""

	def setUp(self) -> None:
		self.workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()

	def test_builds_every_target_on_a_runner_of_its_own(self) -> None:
		for target, runner in (
			("darwin-arm64", "macos-15"),
			("linux-x64", "ubuntu-24.04"),
			("linux-arm64", "ubuntu-24.04-arm"),
		):
			with self.subTest(target=target):
				self.assertIn(f"- target: {target}\n            runner: {runner}", self.workflow)
		self.assertEqual(set(TARGETS), {"darwin-arm64", "linux-x64", "linux-arm64"})

	def test_is_called_by_the_workflows_that_build_the_app(self) -> None:
		self.assertIn("workflow_call:", self.workflow)
		self.assertNotIn("tags:", self.workflow)
		for name in ("ci.yml", "nightly.yml"):
			with self.subTest(workflow=name):
				caller = (REPO_ROOT / ".github" / "workflows" / name).read_text()
				self.assertIn("uses: ./.github/workflows/tools.yml", caller)
				# The jobs that build the app take the tools this run built.
				self.assertIn("pattern: tools-*", caller)
				self.assertIn("path: ~/.cache/devhub/tools", caller)

	def test_publishes_nothing(self) -> None:
		self.assertNotIn("gh release", self.workflow)
		self.assertNotIn("contents: write", self.workflow)

	def test_nightly_publishes_no_tool_release_of_its_own(self) -> None:
		nightly = (REPO_ROOT / ".github" / "workflows" / "nightly.yml").read_text()
		for script in ("build_tmux.py", "build_bash.py", "build_tools.py"):
			with self.subTest(script=script):
				self.assertNotIn(f"scripts/{script} ${{{{", nightly)
		self.assertEqual(nightly.count("gh release create"), 1)


class BaselineTest(unittest.TestCase):
	def test_avx_is_flagged_on_x86(self):
		import check_baseline_cpu as c

		listing = (
			"  1:\tvmovdqu (%rax),%ymm0\n"
			"  2:\tvmovdqu (%rax),%xmm0\n"  # AVX at 128 bits
			"  3:\tvpxor %xmm1,%xmm1,%xmm1\n"
			"  4:\tshlx %rax,%rbx,%rcx\n"  # BMI2
			"  5:\tmovdqu (%rax),%xmm0\n"  # SSE2: baseline
			"  6:\tverw %ax\n"
			"  7:\tvmcall\n"
		)
		self.assertEqual(len(c.baseline_violations(listing, "x86_64")), 4)

	def test_lse_is_flagged_on_aarch64(self):
		import check_baseline_cpu as c

		listing = "  1:\tldaddal w1, w2, [x0]\n  2:\tcasal w1, w2, [x0]\n  3:\tldxr w1, [x0]\n"
		self.assertEqual(len(c.baseline_violations(listing, "aarch64")), 2)

	def test_flags_pin_the_baseline(self):
		import build_tmux as t

		self.assertIn("-march=x86-64 ", t.BASELINE_CFLAGS["x86_64"])
		self.assertIn("-march=armv8-a ", t.BASELINE_CFLAGS["aarch64"])

	def test_a_musl_binary_is_started_in_the_musl_root_with_its_lib(self):
		# Node's musl builds: their loader is not on a glibc runner, and their
		# C++ runtime is in the lib/ beside bin/ (fetch-binaries.mjs).
		import struct

		import check_baseline_cpu as c

		def elf(path: Path, loader: bytes) -> None:
			header = bytearray(64)
			header[:6] = b"\x7fELF\x02\x01"
			struct.pack_into("<HH", header, 16, 3, 62)
			struct.pack_into("<Q", header, 32, 64)
			struct.pack_into("<HH", header, 54, 56, 1)
			phdr = bytearray(56)
			struct.pack_into("<IIQ", phdr, 0, 3, 4, 120)
			struct.pack_into("<Q", phdr, 32, len(loader) + 1)
			path.write_bytes(bytes(header) + bytes(phdr) + loader + b"\0")

		with tempfile.TemporaryDirectory() as tmp:
			top = Path(tmp) / "node-v24-linux-x64-musl"
			(top / "bin").mkdir(parents=True)
			(top / "lib").mkdir()
			musl = top / "bin" / "node"
			elf(musl, b"/lib/ld-musl-x86_64.so.1")
			glibc = Path(tmp) / "glibc"
			elf(glibc, b"/lib64/ld-linux-x86-64.so.2")
			self.assertEqual(c.interpreter(musl), "/lib/ld-musl-x86_64.so.1")
			self.assertEqual(c.qemu_prefix(glibc, None), ([], None))
			self.assertEqual(
				c.qemu_prefix(musl, None),
				([], "links musl (/lib/ld-musl-x86_64.so.1): give --musl-root to start it"),
			)
			self.assertEqual(
				c.qemu_prefix(musl, Path("/alpine")),
				(["-L", "/alpine", "-E", f"LD_LIBRARY_PATH={top / 'lib'}"], None),
			)

	def test_tools_workflow_checks_on_the_baseline(self):
		workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()
		self.assertIn("scripts/check_baseline_cpu.py", workflow)
		self.assertIn("--disasm", workflow)
		# Ubuntu 26.04's GCC and musl libc.a default to x86-64-v3 (AVX2).
		self.assertNotIn("runner: ubuntu-latest", workflow)


if __name__ == "__main__":
	unittest.main()
