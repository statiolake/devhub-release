#!/usr/bin/env python3
"""The tools release: its names, its tarball's layout, and the pins the app
build checks it against.

`scripts/build_tools.py` writes the tarball, `.github/workflows/tools.yml`
publishes it, and `apps/desktop/scripts/fetch-binaries.mjs` downloads it by
the URL `apps/desktop/product.json` states. Nothing checks at runtime that
these agree. If they do not, the app build fails with a 404 or with a sha256
that does not match.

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
from build_tools import TOOLS, check_layout, pack, release_tag, tarball_name, top_level_dir
from build_tmux import TARGETS
from product_metadata import PRODUCT

REPO_ROOT = Path(__file__).resolve().parent.parent


class Pins(unittest.TestCase):
	def test_product_states_the_versions_the_scripts_build(self) -> None:
		for tool, version in TOOLS.items():
			with self.subTest(tool=tool):
				self.assertEqual(PRODUCT[f"{tool}Version"], version)

	def test_every_target_has_a_url_on_the_tools_release(self) -> None:
		version = build_tools.tools_version()
		urls = PRODUCT["toolsDownloadUrls"]
		self.assertEqual(set(urls), set(TARGETS))
		for target in TARGETS:
			with self.subTest(target=target):
				self.assertEqual(
					urls[target],
					"https://github.com/statiolake/devhub/releases/download/"
					f"{release_tag(version)}/{tarball_name(version, target)}",
				)

	def test_every_target_is_pinned_by_sha256(self) -> None:
		pins = PRODUCT["toolsDownloadSha256"]
		self.assertEqual(set(pins), set(TARGETS))
		for target, digest in pins.items():
			with self.subTest(target=target):
				self.assertRegex(digest, r"^[0-9a-f]{64}$")

	def test_the_only_upstream_binary_pinned_is_rg(self) -> None:
		# Every binary DevHub carries is its own tools release's, but ripgrep,
		# which upstream publishes as exactly what DevHub needs: a static musl
		# build per Linux host, and this Mac's own.
		pinned = {key[: -len("DownloadUrls")] for key in PRODUCT if key.endswith("DownloadUrls")}
		self.assertEqual(pinned, {"tools", "rg"})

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
		self.assertEqual(release_tag("1"), "tools-1")
		self.assertEqual(tarball_name("1", "linux-x64"), "devhub-tools-1-linux-x64.tar.gz")
		self.assertEqual(top_level_dir("linux-arm64"), "devhub-tools-linux-arm64")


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
		tarball = pack("7", "linux-x64", built, self.work / "out")
		self.assertEqual(tarball.name, "devhub-tools-7-linux-x64.tar.gz")
		manifest = check_layout(tarball, "linux-x64")
		self.assertEqual(manifest["toolsVersion"], "7")
		self.assertEqual(manifest["platform"], "linux-x64")
		self.assertEqual(
			{tool: entry["file"] for tool, entry in manifest["tools"].items()},
			{tool: path.name for tool, path in built.items()},
		)

	def test_refuses_a_tool_tarball_that_is_not_what_tools_json_states(self) -> None:
		built = {tool: self.tool_tarball(tool) for tool in TOOLS}
		tarball = pack("7", "linux-x64", built, self.work / "out")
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
			check_layout(broken, "linux-x64")


class Workflow(unittest.TestCase):
	"""The workflow that publishes it, read as text."""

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

	def test_runs_on_the_tag_and_checks_it_against_the_script(self) -> None:
		self.assertIn('tags: ["tools-*"]', self.workflow)
		self.assertIn("scripts/build_tools.py --print-version", self.workflow)
		self.assertIn('"tools-$version"', self.workflow)

	def test_publishes_sha256sums_beside_the_tarballs(self) -> None:
		self.assertIn("dist/devhub-tools-*.tar.gz dist/SHA256SUMS", self.workflow)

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

	def test_tools_workflow_checks_on_the_baseline(self):
		workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()
		self.assertIn("scripts/check_baseline_cpu.py", workflow)
		self.assertIn("--disasm", workflow)
		# Ubuntu 26.04's GCC and musl libc.a default to x86-64-v3 (AVX2).
		self.assertNotIn("runner: ubuntu-latest", workflow)


if __name__ == "__main__":
	unittest.main()
