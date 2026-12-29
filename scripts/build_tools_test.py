#!/usr/bin/env python3
"""DevHub's tools: their keys, their cache, and the workflow that builds them
on CI.

`scripts/build_tools.py` builds each tool (or takes it from its cache,
by key), `apps/desktop/scripts/fetch-binaries.mjs` runs it for every target
the app carries, and `.github/workflows/tools.yml` builds each target on a
runner of its own and hands it to the jobs that build the app in the same
run. No release is published or asked.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import io
import json
import shutil
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import build_recipe
import build_tools
from build_recipe import BuildFailed
from build_tools import (
	MANIFEST,
	MODULES,
	TARGETS,
	TOOLS,
	assessment_hint,
	start_cost_said,
	step_times,
	cached_part,
	check_part,
	container,
	ensure,
	manifest_of,
	part_path,
	tool_key,
	tools_key,
)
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


class Key(unittest.TestCase):
	"""What moves a key is `build_recipe_test.py`'s; this is who is given which."""

	def setUp(self) -> None:
		tool_key.cache_clear()
		self.addCleanup(tool_key.cache_clear)

	def keys(self) -> dict[tuple[str, str], str]:
		tool_key.cache_clear()
		return {(target, tool): tool_key(target, tool) for target in TARGETS for tool in TOOLS}

	def test_every_tool_of_every_target_has_its_own(self) -> None:
		keys = self.keys()
		self.assertEqual(len(set(keys.values())), len(TARGETS) * len(TOOLS))
		for key in keys.values():
			self.assertRegex(key, r"^[0-9a-f]{20}$")

	def test_is_the_same_wherever_it_is_asked(self) -> None:
		# A Mac asks for the linux-x64 build a container or a CI runner of that
		# architecture made.
		keys = self.keys()
		for system, machine in (("Darwin", "arm64"), ("Linux", "x86_64"), ("Linux", "aarch64")):
			with self.subTest(system=system, machine=machine), mock.patch("platform.system", return_value=system), (
				mock.patch("platform.machine", return_value=machine)
			), mock.patch("shutil.which", return_value=None), mock.patch.dict("os.environ", {"PATH": "/x"}, clear=True):
				self.assertEqual(self.keys(), keys)

	def test_the_container_is_in_every_linux_key_and_in_no_other(self) -> None:
		before = self.keys()
		with mock.patch.object(build_tools, "container", return_value="FROM another\n"):
			after = self.keys()
		moved = {target for (target, tool), key in after.items() if key != before[target, tool]}
		still = {target for (target, tool), key in after.items() if key == before[target, tool]}
		self.assertEqual((moved, still), ({"linux-x64", "linux-arm64"}, {"darwin-arm64"}))

	def test_the_container_is_the_dockerfile_without_its_comments(self) -> None:
		text = container()
		self.assertTrue(text.startswith("FROM ubuntu:24.04@sha256:"), text)
		self.assertIn("musl-tools", text)
		self.assertNotIn("#", text)
		with tempfile.TemporaryDirectory() as directory:
			copy = Path(directory) / "Dockerfile"
			copy.write_text("# syntax=x\n\nFROM a  \n# Why.\nRUN b \\\n\t# and c\n\tc\n")
			with mock.patch.object(build_tools, "DOCKERFILE", copy):
				self.assertEqual(container(), "FROM a\nRUN b \\\n\tc\n")

	def test_a_change_to_one_tool_builds_that_one_again(self) -> None:
		before = self.keys()
		with mock.patch.object(MODULES["bash"], "VERSION", "5.3.21"):
			after = self.keys()
		self.assertEqual({tool for (target, tool), key in after.items() if key != before[target, tool]}, {"bash"})

	def test_ci_keeps_a_targets_tools_under_their_keys_and_the_check_they_passed(self) -> None:
		one = tools_key(["linux-x64"])
		self.assertRegex(one, r"^[0-9a-f]{20}$")
		self.assertEqual(len({one, tools_key(["linux-arm64"]), tools_key(["darwin-arm64"]), tools_key(TARGETS)}), 4)
		# A check made stricter is asked of a build that passed the one before.
		with mock.patch.object(build_recipe, "code_of", return_value="another"):
			self.assertNotEqual(tools_key(["linux-x64"]), one)
		workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()
		self.assertIn("scripts/build_tools.py --print-key ${{ matrix.target }}", workflow)
		self.assertIn("actions/cache@", workflow)
		self.assertIn("~/.cache/devhub/tools", workflow)
		self.assertNotIn("hashFiles(", workflow)


class Assessment(unittest.TestCase):
	def test_a_slow_first_start_names_the_setting_that_stops_it(self) -> None:
		hint = assessment_hint((0.25, 0.004))
		assert hint is not None
		self.assertIn("each configure waits for that once per program it links", hint.lower())
		self.assertIn("Developer Tools", hint)
		self.assertIn("Privacy & Security", hint)
		self.assertIn("spctl developer-mode enable-terminal", hint)

	def test_says_nothing_when_a_new_program_starts_as_fast_as_an_old_one(self) -> None:
		self.assertIsNone(assessment_hint((0.006, 0.004)))

	def test_what_starting_a_program_costs_is_said_either_way(self) -> None:
		said = start_cost_said("linux-x64", (0.25, 0.004))
		self.assertIn("linux-x64: a program starts in 4.0 ms here", said)
		self.assertIn("250.0 ms the first time", said)


class StepTimes(unittest.TestCase):
	"""Where a slow build spends its time is read off its output."""

	def test_a_line_per_package_with_each_step_in_the_order_it_ran(self) -> None:
		self.assertEqual(
			step_times({
				("openssh", "download"): 1.25,
				("zlib 1.4", "configure"): 0.6,
				("libressl 4.4.1", "configure"): 12.6,
				("zlib 1.4", "compile"): 2.0,
				("libressl 4.4.1", "compile"): 185.0,
			}),
			"    openssh         download 1.2s\n"
			"    zlib 1.4        configure 0.6s, compile 2.0s\n"
			"    libressl 4.4.1  configure 13s, compile 3m05s",
		)


class Cache(unittest.TestCase):
	"""A tool is taken from the cache when what would be run is what was run, and never otherwise."""

	def setUp(self) -> None:
		self.work = Path(tempfile.mkdtemp(prefix="tools-test-"))
		self.addCleanup(lambda: shutil.rmtree(self.work, ignore_errors=True))
		self.cache = self.work / "cache"
		self.cache.mkdir()

	def make(self, target: str, tool: str) -> Path:
		"""What a build of `tool` leaves in the cache, with nothing in its files."""
		recipe = MODULES[tool].recipe(target)
		part = part_path(self.cache, target, tool)
		part.mkdir()
		tarball = part / recipe.tarball
		with tarfile.open(tarball, "w:gz") as tar:
			for name, entry in recipe.contents.items():
				info = tarfile.TarInfo(f"{recipe.top}/{name}" + ("/x" if entry.mode is None else ""))
				info.mode = entry.mode or 0o644
				tar.addfile(info, io.BytesIO(b""))
		(part / MANIFEST).write_text(json.dumps(manifest_of(target, tool, tarball)))
		return tarball

	def test_a_build_of_the_same_key_is_taken(self) -> None:
		tarball = self.make("linux-x64", "bash")
		self.assertEqual(cached_part(self.cache, "linux-x64", "bash"), tarball)
		self.assertIsNone(cached_part(self.cache, "linux-arm64", "bash"))
		self.assertIsNone(cached_part(self.cache, "linux-x64", "tmux"))

	def test_one_that_does_not_read_back_is_built_again(self) -> None:
		def wrong_bytes(tarball: Path) -> None:
			tarball.write_bytes(tarball.read_bytes() + b"x")

		def another_key(tarball: Path) -> None:
			stated = json.loads((tarball.parent / MANIFEST).read_text())
			(tarball.parent / MANIFEST).write_text(json.dumps({**stated, "key": "another"}))

		def no_manifest(tarball: Path) -> None:
			(tarball.parent / MANIFEST).unlink()

		def no_tarball(tarball: Path) -> None:
			tarball.unlink()

		for broken in (wrong_bytes, another_key, no_manifest, no_tarball):
			with self.subTest(broken=broken.__name__):
				tarball = self.make("linux-x64", "bash")
				broken(tarball)
				with self.assertRaises(BuildFailed):
					check_part(tarball.parent, "linux-x64", "bash")
				with mock.patch.object(build_tools, "say") as said:
					self.assertIsNone(cached_part(self.cache, "linux-x64", "bash"))
				self.assertIn("no use and was deleted", said.call_args.args[0])
				self.assertFalse(tarball.parent.exists())

	def test_only_what_is_missing_is_built(self) -> None:
		taken = self.make("linux-x64", "tmux")
		asked = []

		def build(target: str, missing: list[str], *_: object) -> None:
			asked.append((target, missing))
			for tool in missing:
				self.make(target, tool)

		with mock.patch.object(build_tools, "build", build), mock.patch.object(build_tools, "say"):
			tarballs = ensure("linux-x64", ["tmux", "bash"], self.cache, self.work, False, 1)
			ensure("linux-x64", ["tmux", "bash"], self.cache, self.work, False, 1)
		self.assertEqual(asked, [("linux-x64", ["bash"])])
		self.assertEqual(tarballs["tmux"], taken)
		self.assertEqual(tarballs["bash"].parent, part_path(self.cache, "linux-x64", "bash"))

	def test_cached_takes_what_is_there_and_never_builds(self) -> None:
		# CI's road on a cache hit: what it hands on without the CPU check is
		# what passed it before, so nothing may be built on that road.
		def ensured() -> dict[str, Path]:
			return ensure("linux-x64", ["tmux", "bash"], self.cache, self.work, False, 1, cached=True)

		with mock.patch.object(build_tools, "build", side_effect=AssertionError), mock.patch.object(build_tools, "say"):
			tarballs = {tool: self.make("linux-x64", tool) for tool in ("tmux", "bash")}
			self.assertEqual(ensured(), tarballs)
			tarballs["bash"].write_bytes(b"damaged")
			for _ in range(2):
				with self.assertRaisesRegex(SystemExit, "has no bash of linux-x64 .*--cached builds nothing"):
					ensured()

	def test_a_tool_is_built_from_its_recipe_with_the_machines_named_variables(self) -> None:
		# The one road from here to a build: `perform`, given the recipe the key
		# is the digest of.
		performed = []

		def perform(recipe: build_recipe.Recipe, machine: build_recipe.Machine) -> Path:
			performed.append((recipe, machine))
			for phase in ("patch", "patch", "configure"):
				with machine.step("bash 5.3", phase):
					pass
			made = self.make("linux-x64", "bash")
			shutil.move(str(made), machine.out / made.name)
			shutil.rmtree(made.parent)
			return machine.out / made.name

		with mock.patch.object(build_recipe, "perform", perform), mock.patch.object(build_tools, "say") as said, (
			mock.patch.object(build_tools, "fetch_all")
		), mock.patch("shutil.which", return_value="/usr/bin/musl-gcc"), mock.patch.dict(
			"os.environ", {"PATH": "/usr/bin", "HOME": "/home/user", "CFLAGS": "-O0"}, clear=True
		):
			build_tools.build_tool("linux-x64", "bash", self.cache, self.work, 3)
		((recipe, machine),) = performed
		self.assertEqual(recipe, MODULES["bash"].recipe("linux-x64"))
		self.assertEqual(machine.variables, {"PATH": "/usr/bin", "HOME": "/home/user"})
		self.assertIsNotNone(cached_part(self.cache, "linux-x64", "bash"))
		# What each step took: on the console, and in the log.
		console = said.call_args.args[0]
		self.assertRegex(
			console,
			r"^linux-x64: bash built in 0\.\ds\n    bash {6}download 0\.0s\n    bash 5\.3  patch 0\.0s, configure 0\.0s$",
		)
		log = (self.work / "logs" / "linux-x64-bash.log").read_text()
		self.assertIn("== bash 5.3: configure\n== bash 5.3: configure took 0.0s\n", log)
		self.assertTrue(log.endswith("Each step took:\n" + console.split("\n", 1)[1] + "\n"), log)
		self.assertEqual([path for path in self.cache.iterdir() if path.name.startswith(".")], [])

	def test_the_checkouts_own_directories_are_not_on_the_path_a_build_is_given(self) -> None:
		# What pnpm puts first: a build started from another worktree asks
		# configure's questions with the same PATH, and takes the kept answers.
		def path(checkout: Path, *more: str) -> str:
			entries = ["./node_modules/.bin", f"{checkout}/node_modules/.bin", *more, "", "/usr/bin", "/bin"]
			with mock.patch.object(build_tools, "REPO_ROOT", checkout.resolve()), mock.patch.dict(
				"os.environ", {"PATH": ":".join(entries)}, clear=True
			):
				return build_tools.machine_variables()["PATH"]

		main, worktree, link = (self.work / name for name in ("main", "worktree", "link"))
		(main / "node_modules" / ".bin").mkdir(parents=True)
		worktree.mkdir()
		# A worktree whose node_modules is another's, and a checkout reached by a link.
		(worktree / "node_modules").symlink_to(main / "node_modules")
		link.symlink_to(main)
		self.assertEqual(path(main), "/usr/bin:/bin")
		self.assertEqual(path(worktree), "/usr/bin:/bin")
		self.assertEqual(path(main, f"{link}/node_modules/.bin"), "/usr/bin:/bin")
		# One beside it whose name starts the same is not in it.
		self.assertEqual(path(main, f"{main}-tools/bin"), f"{main}-tools/bin:/usr/bin:/bin")

	def test_a_missing_compiler_is_said_with_how_to_get_it(self) -> None:
		with mock.patch("shutil.which", return_value=None), self.assertRaisesRegex(
			build_tools.ToolFailed, "musl-gcc is not on the PATH: install it with"
		):
			build_tools.build_tool("linux-x64", "bash", self.cache, self.work, 3)


class ToolsOfATarget(unittest.TestCase):
	"""OpenSSH is the client of the machine the app runs on: it is built there, and for no host."""

	def asked(self, host: str, *argv: str) -> dict[str, list[str]]:
		"""What `build_tools.py ARGV` asks the cache or a build for, on a machine of `host`."""
		found: dict[str, list[str]] = {}

		def ensure(target: str, tools: list[str], *_: object) -> dict[str, Path]:
			found[target] = tools
			return {}

		with tempfile.TemporaryDirectory() as cache, mock.patch.object(build_tools, "host_target", return_value=host), (
			mock.patch.object(build_tools, "ensure", ensure)
		), mock.patch.object(build_tools, "say"), mock.patch(
			"sys.argv", ["build_tools.py", *argv, "--cache-dir", cache, "--work-dir", cache]
		):
			self.assertEqual(build_tools.main(), 0)
		return found

	def test_a_mac_builds_no_openssh_for_linux(self) -> None:
		self.assertEqual(
			self.asked("darwin-arm64", "darwin-arm64", "linux-x64", "linux-arm64"),
			{
				"darwin-arm64": ["tmux", "bash", "openssh"],
				"linux-x64": ["tmux", "bash"],
				"linux-arm64": ["tmux", "bash"],
			},
		)

	def test_a_linux_machine_builds_it_for_itself_alone(self) -> None:
		self.assertEqual(
			self.asked("linux-x64", "linux-x64", "linux-arm64"),
			{"linux-x64": ["tmux", "bash", "openssh"], "linux-arm64": ["tmux", "bash"]},
		)

	def test_ci_builds_every_tool_of_the_target_its_runner_is(self) -> None:
		workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()
		steps = [line for line in workflow.splitlines() if "build_tools.py" in line and "--out-dir" in line]
		# One builds, one takes a cache hit.
		self.assertEqual(["--cached" in step for step in steps], [False, True])
		for step in steps:
			self.assertNotIn("--tools", step)
		for target in TARGETS:
			with self.subTest(target=target):
				self.assertEqual(self.asked(target, target), {target: ["tmux", "bash", "openssh"]})

	def test_one_that_is_named_is_built_wherever_it_is_asked(self) -> None:
		self.assertEqual(self.asked("darwin-arm64", "linux-x64", "--tools", "openssh"), {"linux-x64": ["openssh"]})


class InAContainer(unittest.TestCase):
	def test_docker_builds_what_the_key_has_and_runs_the_missing_tools_only(self) -> None:
		ran = []

		def run(argv: list[str], **given: object) -> mock.Mock:
			ran.append((argv, given))
			if "run" in argv:
				# What the build inside says it took.
				(times.parent).mkdir(parents=True)
				times.write_text("linux-arm64: bash built in 3m05s\n    bash 5.3  configure 2m01s")
			return mock.Mock(returncode=0, stdout="", stderr="")

		with tempfile.TemporaryDirectory() as directory, mock.patch.object(build_tools, "say") as said, mock.patch(
			"shutil.which", return_value="/docker"
		), mock.patch.object(build_tools.subprocess, "run", run):
			times = Path(directory) / "container-linux-arm64" / "build" / "logs" / "linux-arm64-bash.times"
			build_tools.build_in_container("linux-arm64", ["bash"], Path(directory) / "cache", Path(directory), 2)
		self.assertEqual(said.call_args.args[0], "linux-arm64: bash built in 3m05s\n    bash 5.3  configure 2m01s")
		_, (building, given), (running, _) = ran
		self.assertEqual(building[1:4], ["build", "--platform", "linux/arm64"])
		self.assertEqual(given["input"], container().encode())
		self.assertIn(building[building.index("--tag") + 1], running)
		inside = running[running.index("/src/scripts/build_tools.py") + 1 :]
		self.assertEqual(inside[:3], ["linux-arm64", "--tools", "bash"])
		self.assertIn("--locked", inside)


class Workflow(unittest.TestCase):
	"""The workflow that builds them on CI, read as text."""

	def setUp(self) -> None:
		self.workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()

	def test_builds_every_target_on_a_runner_of_its_own(self) -> None:
		for target, runner in (
			("linux-x64", "ubuntu-24.04"),
			("linux-arm64", "ubuntu-24.04-arm"),
		):
			with self.subTest(target=target):
				self.assertIn(f"- target: {target}\n            runner: {runner}", self.workflow)
		self.assertEqual(set(TARGETS), {"darwin-arm64", "linux-x64", "linux-arm64"})

	def test_a_run_needs_one_macos_runner(self) -> None:
		# GitHub often has none to give, and each macOS job is one more to be
		# given (docs/ci.md): the Mac's tools are made in the job that uses them.
		self.assertNotIn("runner: macos", self.workflow)
		for name in ("ci.yml", "nightly.yml"):
			with self.subTest(workflow=name):
				caller = (REPO_ROOT / ".github" / "workflows" / name).read_text()
				self.assertEqual(caller.count("runs-on: macos-"), 1)
				self.assertIn("uses: ./.github/actions/mac-tools", caller)
		tools = (REPO_ROOT / ".github" / "actions" / "mac-tools" / "action.yml").read_text()
		self.assertIn("run: scripts/build_tools.py darwin-arm64\n", tools)
		self.assertIn("uses: ./.github/actions/collect-tools", tools)

	def test_is_called_by_the_workflows_that_build_the_app(self) -> None:
		self.assertIn("workflow_call:", self.workflow)
		self.assertNotIn("tags:", self.workflow)
		for name in ("ci.yml", "nightly.yml"):
			with self.subTest(workflow=name):
				caller = (REPO_ROOT / ".github" / "workflows" / name).read_text()
				self.assertIn("uses: ./.github/workflows/tools.yml", caller)
		collect = (REPO_ROOT / ".github" / "actions" / "collect-tools" / "action.yml").read_text()
		self.assertIn("pattern: tools-*", collect)
		self.assertIn("path: ~/.cache/devhub/tools", collect)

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

		self.assertIn("-march=x86-64 ", t.BASELINE_CFLAGS["x64"])
		self.assertIn("-march=armv8-a ", t.BASELINE_CFLAGS["arm64"])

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

	def test_only_a_build_that_was_checked_goes_on_unchecked(self):
		workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()
		steps = {
			step.split("\n", 1)[0].strip(): step
			for step in workflow.split("      - name: ")[1:]
		}
		missed = "steps.cache.outputs.cache-hit != 'true'"
		for name in ("Install the musl toolchain", "Build the tools", "Check every binary runs on a baseline CPU"):
			self.assertIn(missed, steps[name], name)
		self.assertIn("steps.cache.outputs.cache-hit == 'true'", steps["Take the tools from the cache"])
		self.assertIn("--cached", steps["Take the tools from the cache"])
		# The cache's own key alone: an older build is not a hit, and is not
		# taken for one. It is saved when every step of the job succeeded.
		self.assertIn("uses: actions/cache@v4", steps["Restore the tools build"])
		self.assertNotIn("restore-keys", steps["Restore the tools build"])
		self.assertNotIn("continue-on-error", workflow)

	def test_tools_workflow_checks_on_the_baseline(self):
		workflow = (REPO_ROOT / ".github" / "workflows" / "tools.yml").read_text()
		self.assertIn("scripts/check_baseline_cpu.py", workflow)
		self.assertIn("--disasm", workflow)
		# Ubuntu 26.04's GCC and musl libc.a default to x86-64-v3 (AVX2).
		self.assertNotIn("runner: ubuntu-latest", workflow)

	def test_ci_starts_host_tools_with_baseline_libraries(self):
		workflow = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text()
		job = workflow[workflow.index("\n  baseline-cpu:"):workflow.index("\n  test-mac:")]
		# It fetches binaries and starts them; it compiles nothing.
		self.assertIn('go: "false"', job)
		self.assertNotIn("pnpm run build", job)
		self.assertIn("scripts/check_baseline_cpu.py", workflow)
		# A glibc-linked binary is started with the runner's own glibc, and
		# Ubuntu 26.04's runner installs its amd64v3 (AVX2) build.
		self.assertNotIn("runner: ubuntu-latest", workflow)


if __name__ == "__main__":
	unittest.main()
