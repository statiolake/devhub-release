#!/usr/bin/env python3
"""Build DevHub's tools for the app being built: the binaries no upstream distributes.

DevHub carries two kinds of binary (docs/bundled-binaries.md). ripgrep comes
from its own upstream release, which publishes exactly what DevHub needs:
static builds for every architecture, with checksums. tmux, bash and OpenSSH
have no such release. A static, musl-linked tmux with its own terminfo
database, a static bash with every upstream patch applied, and an OpenSSH
client with LibreSSL and zlib linked in are things DevHub has to build. So
every build of the app builds them. What each build is, is data: the `recipe`
of `build_tmux.py`, `build_bash.py` and `build_openssh.py`, performed by
`build_recipe.py`. This script decides which are needed, where each is
built, and what is taken from the cache.

Nothing is published or downloaded: the app build
(`apps/desktop/scripts/fetch-binaries.mjs`) runs this script for every
target the app carries and unpacks the tarballs into `out/`. There is no
tools release, and no version of the tools apart from the tools' own.

## The key, and the cache

Each tool of each target is named by its key (`tool_key`): the digest of
exactly what is run to build it, its recipe and the code that performs it
(`build_recipe.py` says what is in it and why a step cannot be missing), and
for Linux the container it is built in. It is kept in the tools cache,
`$XDG_CACHE_HOME/devhub/tools` (`~/.cache/devhub/tools`):

    <os>-<arch>-<tool>-<key>/
        tool.json        {"tool", "target", "key", "version", "file", "sha256"}
        devhub-<tool>-<os>-<arch>-<version>.tar.gz

and a later build with the same key takes it from there and builds nothing,
from any checkout or worktree: the key is what is run, not where. A change to
a pin, a patch or an option builds that tool again, and only where it is run
(an option for macOS builds nothing again for Linux). A comment, or how this
script runs the builds, changes no key.

CI keys its own cache on `--print-key TARGET` (`.github/workflows/tools.yml`):
the keys of that target's tools, and the check they passed there
(`check_baseline_cpu.py`).

## What makes a build short

- Every target that is not in the cache is built at once (this machine's
  natively, each Linux one in a container of its own), and within a target
  its tools are built at once: most of a tool's build is configure, which
  runs one test program after another on one CPU. Each `make` is given its
  share of the CPUs.
- Each configure keeps its answers (autoconf's cache file) under the digest
  of everything that decides them, and the next build that asks the same
  questions takes them from there (`build_recipe.Configure`).
- The sources are unpacked and built in `~/.cache/devhub/tools-work` (beside
  the cache), the same for every checkout, and with a PATH that names no
  checkout (`outside_the_checkout`), so those answers hold across
  worktrees. One build of a target runs at a time (a lock beside them); a
  second waits, then takes what the first built.
- Each tool's build writes its own log, `tools-work/logs/<target>-<tool>.log`
  (a container's under `tools-work/container-<target>/build/logs/`); the
  console says which target and tool each line is about, what came from the
  cache, and on a failure which tool failed, its log and the log's last lines.
- Where the time goes is said, not guessed: each tool's build ends with what
  each step of each package took (download, unpack, patch, configure, compile,
  install, check, pack), on the console and in its log, and starts with what
  starting a program costs here (`start_cost`). A configure starts existing
  programs thousands of times, and a few it has just linked.

## Where each target is built

A target is built natively when it is this machine's, and otherwise in a
container of its own architecture (`tools-build.Dockerfile`: Ubuntu 24.04
with the musl toolchain), by this same script running there. So:

- on a Mac, darwin-arm64 natively, linux-arm64 and linux-x64 in Docker
  (`--platform linux/amd64` runs under Rosetta), without OpenSSH, which only
  the machine the app runs on uses (`tools_for`);
- on Linux, its own architecture natively, the other in Docker (emulated:
  the machine must be able to run the other architecture's binaries, which
  `docker run --privileged --rm tonistiigi/binfmt --install all` sets up);
- on CI, each target on a runner of its own architecture, natively.

darwin-arm64 is built on a Mac only. Each tool's build runs the binary it
made, so there is no cross-compiler anywhere: an emulated container runs
the other architecture's.

    scripts/build_tools.py [TARGET ...]          build (or take from the cache) each target, all at once; default: this machine's
    scripts/build_tools.py ... --tools tmux,bash these tools of each target; default: those the app here carries for it
    scripts/build_tools.py ... --cached          take them from the cache or fail: build nothing
    scripts/build_tools.py ... --out-dir DIR     ... and copy each tool's directory of the cache into DIR
    scripts/build_tools.py ... --paths-file F    ... and write {target: {tool: {key, version, path, sha256}}} to F
    scripts/build_tools.py --print-key [TARGET ...]   the key of those targets' tools; default: every target's
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import platform
import shutil
import statistics
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from collections.abc import Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from functools import lru_cache
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_bash  # noqa: E402
import build_openssh  # noqa: E402
import build_recipe  # noqa: E402
import build_tmux  # noqa: E402
from build_recipe import BuildFailed, Machine, Recipe  # noqa: E402
from build_sources import fetch_all  # noqa: E402
from built_app import HOST_TOOLS  # noqa: E402
from product_metadata import HOST_TARGETS, PRODUCT, TARGETS  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent

# Each tool's build script: its `recipe`, the files it downloads, its version.
MODULES = {"tmux": build_tmux, "bash": build_bash, "openssh": build_openssh}

# The tools and the version each one's build script pins. `product.json`
# states the same versions (`tmuxVersion`, `bashVersion`, `opensshVersion`).
# The app build checks each tool against them, and `build_tools_test.py`
# checks the two statements agree.
TOOLS = {tool: module.VERSION for tool, module in MODULES.items()}

DOCKERFILE = REPO_ROOT / "scripts" / "tools-build.Dockerfile"

# Docker's name for each Linux target's architecture.
DOCKER_PLATFORMS = {
	target: target.replace("linux-", "linux/").replace("x64", "amd64") for target in HOST_TARGETS
}


def container() -> str:
	"""The Dockerfile the Linux tools are built in, without its comments: what `docker build` is given.

	A comment is no instruction to Docker either, except a parser directive
	(`# syntax=`), which this file cannot have: it would be dropped here.
	"""
	lines = DOCKERFILE.read_text(encoding="utf-8").splitlines()
	return "".join(f"{line.rstrip()}\n" for line in lines if line.strip() and not line.lstrip().startswith("#"))


@lru_cache(maxsize=None)
def tool_key(target: str, tool: str) -> str:
	"""The name of one tool's build: the digest of what is run to make it, and of nothing else.

	It is the same wherever it is asked: a Mac names by it the linux-x64 build
	its container makes, and CI's the one a runner of that architecture made.
	So every Linux target's has the container in it, a runner's too, which is
	of the same Ubuntu; macOS's never has.
	"""
	return build_recipe.key(MODULES[tool].recipe(target), container() if target.startswith("linux-") else None)


def tools_key(targets: Iterable[str]) -> str:
	"""The name of what CI keeps of these targets: each tool's build, and the check it passed there."""
	return build_recipe.digest(
		[
			{f"{target} {tool}": tool_key(target, tool) for target in targets for tool in TOOLS},
			build_recipe.code_of(REPO_ROOT / "scripts" / "check_baseline_cpu.py"),
		]
	)


def host_target() -> str:
	"""The one target this machine can build itself, as `<os>-<arch>`."""
	os_name = {"darwin": "darwin", "linux": "linux"}.get(platform.system().lower())
	arch = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64"}.get(platform.machine())
	if os_name is None or arch is None:
		raise SystemExit(f"unsupported build machine: {platform.system()} {platform.machine()}")
	return f"{os_name}-{arch}"


def tools_for(target: str) -> list[str]:
	"""The tools an app built on this machine carries for `target`: all of them for this
	machine's own, and for another only those a host is sent.

	CI's Tools job builds each target on a machine of it, so OpenSSH is built
	and checked there for every target.
	"""
	return [tool for tool in TOOLS if target == host_target() or tool in HOST_TOOLS]


def available_cpus() -> int:
	"""The CPUs this process may run on (a container's, under Docker), at least one."""
	if hasattr(os, "sched_getaffinity"):
		return max(1, len(os.sched_getaffinity(0)))
	return os.cpu_count() or 1


def cache_dir() -> Path:
	"""The tools cache: `$XDG_CACHE_HOME/devhub/tools`, else `~/.cache/devhub/tools`."""
	base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
	return Path(base) / "devhub" / "tools"


def default_work_dir(cache: Path) -> Path:
	"""Where the sources are built: beside the cache (`tools-work`), the same for every checkout."""
	return cache.parent / "tools-work"


_say_lock = threading.Lock()


def say(line: str) -> None:
	"""One line of progress; the builds running at once each say theirs whole."""
	with _say_lock:
		print(line, flush=True)


def took(seconds: float) -> str:
	if seconds < 10:
		return f"{seconds:.1f}s"
	minutes, rest = divmod(int(seconds + 0.5), 60)
	return f"{minutes}m{rest:02d}s" if minutes else f"{rest}s"


def tail(log: Path, lines: int = 40) -> str:
	"""The last lines of a log, indented, to print where the failure is reported."""
	try:
		text = log.read_text(errors="replace").splitlines()[-lines:]
	except OSError as error:
		return f"    (its log cannot be read: {error})"
	return "\n".join(f"    {line}" for line in text)


def sha256_of(path: Path) -> str:
	return hashlib.sha256(path.read_bytes()).hexdigest()


# What a tool's directory in the cache says it holds, beside the tarball.
MANIFEST = "tool.json"


def part_path(cache: Path, target: str, tool: str) -> Path:
	"""The directory of the cache one tool's build is kept in."""
	return cache / f"{target}-{tool}-{tool_key(target, tool)}"


def manifest_of(target: str, tool: str, tarball: Path) -> dict[str, str]:
	return {
		"tool": tool,
		"target": target,
		"key": tool_key(target, tool),
		"version": TOOLS[tool],
		"file": tarball.name,
		"sha256": sha256_of(tarball),
	}


def check_part(part: Path, target: str, tool: str) -> Path:
	"""One tool's directory of the cache, read back: its tarball, or `BuildFailed` saying what is wrong."""
	recipe = MODULES[tool].recipe(target)
	tarball = part / recipe.tarball
	try:
		stated = json.loads((part / MANIFEST).read_text())
		if stated != manifest_of(target, tool, tarball):
			raise BuildFailed(f"{part / MANIFEST} does not state the {tarball.name} beside it")
		build_recipe.check_tarball(tarball, recipe)
	except (tarfile.TarError, OSError, EOFError, ValueError) as error:
		raise BuildFailed(f"{part} cannot be read back: {error}") from None
	return tarball


def cached_part(cache: Path, target: str, tool: str) -> Path | None:
	"""One tool's tarball from the cache; None when it is not there or unreadable."""
	part = part_path(cache, target, tool)
	if not part.is_dir():
		return None
	try:
		return check_part(part, target, tool)
	except BuildFailed as error:
		say(f"{target}: the cached {tool} is no use and was deleted ({error})")
		shutil.rmtree(part, ignore_errors=True)
		return None


class ToolFailed(Exception):
	def __init__(self, target: str, tool: str, why: str, log: Path) -> None:
		super().__init__(f"{target}'s {tool} {why}. Its log: {log}\n  The log's last lines:\n{tail(log)}")


# How to get the compiler a recipe names (`CC`), when it is not on the PATH.
COMPILERS = {
	"musl-gcc": (
		"install it with `sudo apt-get install -y musl-tools`. A glibc build is not a "
		"substitute: see the top of scripts/build_tmux.py"
	),
	"cc": "install Xcode's command line tools (`xcode-select --install`), or build-essential on Ubuntu",
}


def outside_the_checkout(path: str) -> str:
	"""`path` (a PATH) without this checkout's directories, and without relative ones.

	The app build runs this under pnpm, which puts the checkout's
	`node_modules/.bin` first, once by its whole path and once relative. No
	tool is built with anything in it, and a PATH that names the checkout is
	another PATH in the next worktree: configure's kept answers are for the
	PATH they were asked with.
	"""

	def outside(entry: str) -> bool:
		directory = Path(entry)
		return directory.is_absolute() and not any(
			REPO_ROOT in (place, *place.parents) for place in (directory, directory.resolve())
		)

	return os.pathsep.join(filter(outside, path.split(os.pathsep)))


def step_times(spent: dict[tuple[str, str], float]) -> str:
	"""What each step took, a line per package, in the order they first ran."""
	packages: dict[str, list[str]] = {}
	for (package, phase), seconds in spent.items():
		packages.setdefault(package, []).append(f"{phase} {took(seconds)}")
	width = max(map(len, packages), default=0)
	return "\n".join(f"    {package:<{width}}  {', '.join(phases)}" for package, phases in packages.items())


def times_path(logs: Path, target: str, tool: str) -> Path:
	"""Where a tool's build leaves what it says it took, for the build outside when it runs in a container."""
	return logs / f"{target}-{tool}.times"


def machine_variables() -> dict[str, str]:
	"""What a build is given of this process's environment: `INHERITED`, and nothing of the checkout."""
	variables = {name: os.environ[name] for name in build_recipe.INHERITED if name in os.environ}
	if "PATH" in variables:
		variables["PATH"] = outside_the_checkout(variables["PATH"])
	return variables


def build_tool(target: str, tool: str, cache: Path, work: Path, jobs: int) -> Path:
	"""One tool of this machine's target, built from its recipe, into the cache."""
	recipe: Recipe = MODULES[tool].recipe(target)
	logs = work / "logs"
	logs.mkdir(parents=True, exist_ok=True)
	log = logs / f"{target}-{tool}.log"
	place = work / f"{tool}-build" / target
	staging = Path(tempfile.mkdtemp(prefix=f".{target}-{tool}-", dir=cache))
	# What each (package, phase) took; one that runs in several steps, their sum.
	spent: dict[tuple[str, str], float] = {}
	started = time.monotonic()
	try:
		with log.open("w", encoding="utf-8") as output:

			def write(line: str) -> None:
				output.write(f"{line}\n")
				output.flush()

			@contextmanager
			def step(package: str, phase: str) -> Iterator[None]:
				write(f"== {package}: {phase}")
				began = time.monotonic()
				try:
					yield
				finally:
					seconds = time.monotonic() - began
					spent[package, phase] = spent.get((package, phase), 0.0) + seconds
					write(f"== {package}: {phase} took {took(seconds)}")

			machine = Machine(
				work=place,
				downloads=place / "downloads",
				out=staging,
				variables=machine_variables(),
				jobs=jobs,
				answers=work / "configure",
				log=output,
				step=step,
			)
			try:
				compiler = recipe.environment["CC"]
				if shutil.which(compiler, path=machine.variables.get("PATH")) is None:
					raise BuildFailed(f"{compiler} is not on the PATH: {COMPILERS[compiler]}")
				with step(tool, "download"):
					fetch_all(MODULES[tool].DOWNLOADS, machine.downloads, write)
				tarball = build_recipe.perform(recipe, machine)
			except (BuildFailed, SystemExit, OSError, tarfile.TarError) as error:
				write(f"{type(error).__name__}: {error}")
				raise ToolFailed(target, tool, f"failed after {took(time.monotonic() - started)}", log) from None
			finally:
				write(f"Each step took:\n{step_times(spent)}")
		(staging / MANIFEST).write_text(json.dumps(manifest_of(target, tool, tarball), indent=2, sort_keys=True) + "\n")
		# Renamed into the cache whole, so an interrupted build never leaves
		# half a tool under the name a later build takes. (mkdtemp's 0700 is not
		# what a cache other users of this machine may read is.)
		staging.chmod(0o755)
		part = part_path(cache, target, tool)
		shutil.rmtree(part, ignore_errors=True)
		staging.replace(part)
	finally:
		shutil.rmtree(staging, ignore_errors=True)
	said = f"{target}: {tool} built in {took(time.monotonic() - started)}\n{step_times(spent)}"
	times_path(logs, target, tool).write_text(said, encoding="utf-8")
	say(said)
	return part / tarball.name


def start_cost(runs: int = 3) -> tuple[float, float] | None:
	"""How long a just-linked program takes to start here, the first time and the second (as any other).

	None where it cannot be measured (no `cc`).
	"""
	if shutil.which("cc") is None:
		return None
	first: list[float] = []
	again: list[float] = []
	with tempfile.TemporaryDirectory(prefix="devhub-tools-probe-") as directory:
		for n in range(runs):
			source = Path(directory) / f"probe{n}.c"
			source.write_text(f"int main(void) {{ return {n} * 0; }}\n")
			program = Path(directory) / f"probe{n}"
			if subprocess.run(["cc", "-o", str(program), str(source)], capture_output=True).returncode != 0:
				return None
			for times in (first, again):
				started = time.monotonic()
				subprocess.run([str(program)], capture_output=True)
				times.append(time.monotonic() - started)
	return statistics.median(first), statistics.median(again)


def start_cost_said(target: str, cost: tuple[float, float]) -> str:
	"""What starting programs costs this build: the figure a slow configure is a multiple of."""
	first, again = cost
	return (
		f"{target}: a program starts in {again * 1000:.1f} ms here, and one linked just now in "
		f"{first * 1000:.1f} ms the first time. A configure starts existing programs thousands of "
		"times, and a few it has just linked"
	)


def assessment_hint(cost: tuple[float, float]) -> str | None:
	"""What to do when macOS assesses every new program before it runs, or None when it does not."""
	first, again = cost
	if first - again < 0.03 or first < 3 * again:
		return None
	return (
		"  The first start is slow because macOS assesses every new program before it runs. Each "
		"configure waits for that once per program it links and runs.\n"
		"  To stop it: System Settings > Privacy & Security > Developer Tools, add the app this build "
		"runs under and turn it on: DevHub when it runs in a DevHub terminal (or from an Agent in "
		"DevHub), otherwise the terminal app it runs in (Terminal, iTerm, ...). If there is no "
		"Developer Tools there, `sudo spctl developer-mode enable-terminal` adds it. Then quit and "
		"reopen that app and run the build again (docs/bundled-binaries.md)."
	)


def build_here(target: str, missing: list[str], cache: Path, work: Path, at_once: int) -> None:
	"""`missing` tools of this machine's own target, built natively, at once, into the cache."""
	cost = start_cost()
	if cost is not None:
		hint = assessment_hint(cost) if target.startswith("darwin-") else None
		say("\n".join(filter(None, (start_cost_said(target, cost), hint))))
	# Every tool of every target being built (`at_once` targets) shares
	# the CPUs. configure runs on one CPU at a time and make on as many as
	# it is given, and most of the time the builds are configuring: each
	# make is given twice its share, so one that runs while the others
	# configure is not left with one CPU.
	chains = len(missing) * at_once
	jobs = max(2, -(-2 * available_cpus() // chains))
	say(
		f"{target}: building {', '.join(missing)} here, at once (make -j{jobs} each; "
		f"logs: {work / 'logs'}/{target}-<tool>.log)"
	)
	failures: list[str] = []
	with ThreadPoolExecutor(max_workers=len(missing)) as pool:
		running = {tool: pool.submit(build_tool, target, tool, cache, work, jobs) for tool in missing}
		for tool, future in running.items():
			try:
				future.result()
			except ToolFailed as error:
				failures.append(str(error))
			except OSError as error:
				failures.append(f"{target}'s {tool} could not be built: {error}")
	if failures:
		raise SystemExit(
			"build_tools.py: " + "\n".join(failures)
			+ "\n  The tools that were built are in the cache: running the build again builds only the ones that failed."
		)


def docker_fails(target: str, why: str) -> SystemExit:
	return SystemExit(
		f"build_tools.py: {target}'s tools are built in a Linux container on {host_target()}, "
		f"and {why}.\n"
		"  Install Docker and start it: Docker Desktop on a Mac (it runs linux/amd64 under "
		"Rosetta and linux/arm64 natively), Docker Engine on Linux. On Linux, a container of "
		"the other architecture also needs its binaries registered with the kernel: "
		"`docker run --privileged --rm tonistiigi/binfmt --install all` (docs/bundled-binaries.md)."
	)


# The variables a container is given from here: how to reach the network
# through a proxy, and which CA to trust for it. Nothing else of this
# environment goes in.
PASSED_VARIABLES = ("HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy")
CA_VARIABLES = ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE")


def build_in_container(target: str, missing: list[str], cache: Path, work: Path, at_once: int) -> None:
	"""`missing` tools of a Linux target of another architecture: this script, run in a container of its own."""
	docker = shutil.which("docker")
	if docker is None:
		raise docker_fails(target, "`docker` is not on the PATH")
	asked = subprocess.run([docker, "info", "--format", "{{.ServerVersion}}"], capture_output=True, text=True)
	if asked.returncode != 0:
		raise docker_fails(target, f"the Docker daemon does not answer ({asked.stderr.strip() or asked.stdout.strip()})")
	docker_platform = DOCKER_PLATFORMS[target]
	# Named by the container alone, so another build in the same container
	# reuses the image Docker already has.
	instructions = container()
	image = f"devhub-tools-build:{build_recipe.digest(instructions)}-{target}"
	container_work = work / f"container-{target}"
	logs = work / "logs"
	logs.mkdir(parents=True, exist_ok=True)
	log = logs / f"{target}.log"
	say(
		f"{target}: building {', '.join(missing)} in a container ({docker_platform}, {image}); log: {log}, "
		f"each tool's: {container_work / 'build' / 'logs'}"
	)
	# What each tool's build in there says it took is said here when it is done.
	times = [times_path(container_work / "build" / "logs", target, tool) for tool in missing]
	for path in times:
		path.unlink(missing_ok=True)
	output = log.open("w")
	started = time.monotonic()
	proxies = [arg for name in PASSED_VARIABLES if name in os.environ for arg in ("--build-arg", name)]
	built_image = subprocess.run(
		[docker, "build", "--platform", docker_platform, "--tag", image, *proxies, "-"],
		input=instructions.encode(),
		stdout=output,
		stderr=subprocess.STDOUT,
	)
	if built_image.returncode != 0:
		output.close()
		raise docker_fails(
			target,
			f"`docker build` of {DOCKERFILE.relative_to(REPO_ROOT)} for {docker_platform} failed "
			"(`exec format error` in it means this machine cannot run that architecture's binaries). "
			f"Its log: {log}\n  The log's last lines:\n{tail(log)}",
		)
	say(f"{target}: the container's image was ready in {took(time.monotonic() - started)}")
	home = container_work / "home"
	home.mkdir(parents=True, exist_ok=True)
	mounts = [
		"--volume", f"{REPO_ROOT}:/src:ro",
		"--volume", f"{container_work}:/work",
		"--volume", f"{cache}:/cache",
	]
	variables = [
		"--env", "HOME=/work/home",
		"--env", "XDG_CACHE_HOME=/work/home/.cache",
		# The checkout is mounted read-only: no bytecode is written beside it.
		"--env", "PYTHONDONTWRITEBYTECODE=1",
	]
	for name in PASSED_VARIABLES:
		if name in os.environ:
			variables += ["--env", name]
	ca = next((os.environ[name] for name in CA_VARIABLES if os.environ.get(name)), None)
	if ca is not None and Path(ca).is_file():
		mounts += ["--volume", f"{Path(ca).resolve()}:/etc/devhub-ca.pem:ro"]
		variables += ["--env", "SSL_CERT_FILE=/etc/devhub-ca.pem"]
	# As this machine's user, so what it writes to the cache is theirs. That
	# user is given an entry in the container's passwd: ssh refuses to start
	# (even for `-V`, which the OpenSSH build runs) as a uid with none.
	uid, gid = os.getuid(), os.getgid()
	accounts = container_work / "accounts"
	accounts.mkdir(parents=True, exist_ok=True)
	(accounts / "passwd").write_text(
		"root:x:0:0:root:/root:/bin/sh\n" + (f"build:x:{uid}:{gid}:build:/work/home:/bin/sh\n" if uid != 0 else "")
	)
	(accounts / "group").write_text("root:x:0:\n" + (f"build:x:{gid}:\n" if gid != 0 else ""))
	mounts += [
		"--volume", f"{accounts / 'passwd'}:/etc/passwd:ro",
		"--volume", f"{accounts / 'group'}:/etc/group:ro",
	]
	user = ["--user", f"{uid}:{gid}"]
	ran = subprocess.run(
		[
			docker, "run", "--rm", "--platform", docker_platform, *user, *mounts, *variables,
			"--workdir", "/work", image,
			"python3", "/src/scripts/build_tools.py", target, "--tools", ",".join(missing),
			"--cache-dir", "/cache", "--work-dir", "/work/build",
			# This process holds the target's lock.
			"--locked",
			"--targets-at-once", str(at_once),
		],
		stdin=subprocess.DEVNULL,
		stdout=output,
		stderr=subprocess.STDOUT,
	)
	output.close()
	for path in times:
		if path.is_file():
			say(path.read_text(encoding="utf-8"))
	if ran.returncode != 0:
		raise SystemExit(
			f"build_tools.py: {target}'s build in its container failed (exit {ran.returncode}). "
			f"Its log: {log} (each tool's: {container_work / 'build' / 'logs'})\n"
			f"  The log's last lines:\n{tail(log)}"
		)


@contextmanager
def target_lock(work: Path, target: str) -> Iterator[None]:
	"""One build of `target` at a time on this machine, whichever checkout runs it."""
	locks = work / "locks"
	locks.mkdir(parents=True, exist_ok=True)
	with (locks / f"{target}.lock").open("w") as lock:
		try:
			fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
		except BlockingIOError:
			say(f"{target}: another build of it is running; waiting for it ({locks / f'{target}.lock'})")
			fcntl.flock(lock, fcntl.LOCK_EX)
		try:
			yield
		finally:
			fcntl.flock(lock, fcntl.LOCK_UN)


def build(target: str, missing: list[str], cache: Path, work: Path, at_once: int) -> None:
	"""`missing` tools of `target`, built (here or in a container) into the cache."""
	if target == host_target():
		build_here(target, missing, cache, work, at_once)
	elif target.startswith("linux-"):
		build_in_container(target, missing, cache, work, at_once)
	else:
		raise SystemExit(
			f"build_tools.py: {target}'s tools build on a Mac only, not on {host_target()} "
			"(there is no container for macOS)"
		)


def ensure(
	target: str, tools: list[str], cache: Path, work: Path, locked: bool, at_once: int, cached: bool = False
) -> dict[str, Path]:
	"""Each of `tools`' tarball for `target`: from the cache, or (not when `cached`) built, under the target's lock."""

	def look() -> dict[str, Path | None]:
		return {tool: cached_part(cache, target, tool) for tool in tools}

	found = look()
	if cached and None in found.values():
		missing = ", ".join(tool for tool, tarball in found.items() if tarball is None)
		raise SystemExit(
			f"build_tools.py: the cache ({cache}) has no {missing} of {target} under this tree's keys, and "
			"--cached builds nothing. Run it without --cached to build what is missing."
		)
	if None in found.values():
		started = time.monotonic()
		with nullcontext() if locked else target_lock(work, target):
			# Another build may have made some while this one waited.
			found = look()
			missing = [tool for tool, tarball in found.items() if tarball is None]
			if missing:
				build(target, missing, cache, work, at_once)
				if not locked:
					say(f"{target}: built {', '.join(missing)} in {took(time.monotonic() - started)}")
				found.update({tool: check_part(part_path(cache, target, tool), target, tool) for tool in missing})
				tools = [tool for tool in tools if tool not in missing]
	if tools:
		say(f"{target}: {', '.join(tools)} from the cache ({cache})")
	return {tool: tarball for tool, tarball in found.items() if tarball is not None}


def check_pins() -> None:
	for tool, version in TOOLS.items():
		pinned = PRODUCT.get(f"{tool}Version")
		if pinned != version:
			raise SystemExit(f"product.json says {tool} {pinned}; scripts/build_{tool}.py builds {version}")


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
	parser.add_argument(
		"targets",
		nargs="*",
		help=f"the targets to build, of {', '.join(TARGETS)}: this machine's by default",
	)
	parser.add_argument(
		"--print-key",
		action="store_true",
		help="print the key of the named targets' tools (of every target's by default) and exit",
	)
	parser.add_argument(
		"--tools",
		help=f"these, comma-separated, of {', '.join(TOOLS)} (default: those an app built here carries for each target)",
	)
	parser.add_argument(
		"--cached",
		action="store_true",
		help="take the tools from the cache, and fail when one is not there instead of building it",
	)
	parser.add_argument("--out-dir", type=Path, help="also copy each tool's directory of the cache into this directory")
	parser.add_argument(
		"--paths-file",
		type=Path,
		help="write {target: {tool: {key, version, path, sha256}}}, each path in the cache, to this file",
	)
	parser.add_argument("--cache-dir", type=Path, default=None, help="the tools cache (default: ~/.cache/devhub/tools)")
	parser.add_argument(
		"--work-dir",
		type=Path,
		default=None,
		help="where the sources are unpacked and built, and each configure's answers and each "
		"build's log are kept (default: tools-work beside the cache)",
	)
	# Given by the build that runs this script in a container, which holds the target's lock.
	parser.add_argument("--locked", action="store_true", help=argparse.SUPPRESS)
	# ...and says how many targets it is building at once, which share the CPUs.
	parser.add_argument("--targets-at-once", type=int, default=None, help=argparse.SUPPRESS)
	args = parser.parse_args()
	unknown = [target for target in args.targets if target not in TARGETS]
	if unknown:
		parser.error(f"no such target: {', '.join(unknown)} (the targets are {', '.join(TARGETS)})")
	if args.print_key:
		print(tools_key(args.targets or TARGETS))
		return 0
	named = args.tools.split(",") if args.tools else None
	unknown = [tool for tool in named or () if tool not in TOOLS]
	if unknown:
		parser.error(f"no such tool: {', '.join(unknown)} (the tools are {', '.join(TOOLS)})")
	check_pins()
	cache = (args.cache_dir or cache_dir()).resolve()
	work = (args.work_dir or default_work_dir(cache)).resolve()
	cache.mkdir(parents=True, exist_ok=True)
	targets = {target: named or tools_for(target) for target in args.targets or [host_target()]}
	say(f"DevHub's tools for {', '.join(targets)} (built on {host_target()}, {platform.platform()})")
	started = time.monotonic()
	at_once = args.targets_at_once or max(
		1, sum(any(not part_path(cache, target, tool).is_dir() for tool in tools) for target, tools in targets.items())
	)
	built: dict[str, dict[str, Path]] = {}
	failures: list[str] = []
	# Every target at once: this machine's natively, each Linux one in its
	# own container. A failure is reported once the others are done, and what
	# they built stays in the cache.
	with ThreadPoolExecutor(max_workers=len(targets)) as pool:
		running = {
			target: pool.submit(ensure, target, tools, cache, work, args.locked, at_once, args.cached)
			for target, tools in targets.items()
		}
		for target, future in running.items():
			try:
				built[target] = future.result()
			except SystemExit as error:
				failures.append(str(error.code))
			except (BuildFailed, OSError, subprocess.SubprocessError) as error:
				failures.append(f"build_tools.py: {target}'s tools could not be built: {error}")
	if failures:
		raise SystemExit(
			"\n".join(failures)
			+ f"\nbuild_tools.py: {len(failures)} of {len(targets)} targets failed (above); "
			f"done: {', '.join(built) or 'none'}."
			+ ("" if args.cached else " Running it again builds only what failed.")
		)
	if args.out_dir is not None:
		for tarballs in built.values():
			for tarball in tarballs.values():
				shutil.copytree(tarball.parent, args.out_dir / tarball.parent.name, dirs_exist_ok=True)
	if args.paths_file is not None:
		listed = {
			target: {
				tool: {
					**{name: json.loads((tarball.parent / MANIFEST).read_text())[name] for name in ("key", "version", "sha256")},
					"path": str(tarball),
				}
				for tool, tarball in tarballs.items()
			}
			for target, tarballs in built.items()
		}
		args.paths_file.write_text(json.dumps(listed, indent=2) + "\n")
	say(f"DevHub's tools for {', '.join(targets)}: ready in {took(time.monotonic() - started)}")
	return 0


if __name__ == "__main__":
	sys.exit(main())
