#!/usr/bin/env python3
"""Build DevHub's tools for the app being built: the binaries no upstream distributes.

DevHub carries two kinds of binary (docs/bundled-binaries.md). ripgrep comes
from its own upstream release, which publishes exactly what DevHub needs:
static builds for every architecture, with checksums. tmux, bash and OpenSSH
have no such release. A static, musl-linked tmux with its own terminfo
database, a static bash with every upstream patch applied, and an OpenSSH
client with LibreSSL and zlib linked in are things DevHub has to build. So
every build of the app builds them, `build_tmux.py`, `build_bash.py` and
`build_openssh.py` once each per target, packed into one tarball per target:

    devhub-tools-<os>-<arch>-<key>.tar.gz
        devhub-tools-<os>-<arch>/
            tools.json        {"key", "platform", "tools": {tool: {version, file, sha256}}}
            devhub-tmux-<os>-<arch>-<version>.tar.gz
            devhub-bash-<os>-<arch>-<version>.tar.gz
            devhub-openssh-<os>-<arch>-<version>.tar.gz

Nothing is published or downloaded: the app build
(`apps/desktop/scripts/fetch-binaries.mjs`) runs this script for every
target the app carries and unpacks the tarballs into `out/`. There is no
tools release, and no version of the tools apart from the tools' own.

## The key, and the cache

A build is named by its key: a digest of every file that decides what is
built (`INPUTS`: the build scripts, which pin each source by version and
sha256, the tmux patches, and the container the Linux tools are built in).
A built tarball is kept in the tools cache, `$XDG_CACHE_HOME/devhub/tools`
(`~/.cache/devhub/tools`), under its target and key, and a later build with
the same key takes it from there and builds nothing, from any checkout or
worktree: the key is the files' contents, not where they are. A change to
any input is a new key, and the next app build builds it. CI keys its own
cache on the same key (`--print-key`, `.github/workflows/tools.yml`): one
list of inputs, here.

Each tool's own tarball is kept too, under the key of the inputs that tool
reads (`tool_key`: the files every tool reads, and its own), so a change to
`build_bash.py` builds bash again and takes tmux and OpenSSH from the cache.

## What makes a build short

- Every target that is not in the cache is built at once (this machine's
  natively, each Linux one in a container of its own), and within a target
  its three tools are built at once, each in a process of its own: most of a
  tool's build is configure, which runs one test program after another on
  one CPU. Each `make` is given its share of the CPUs (`DEVHUB_MAKE_JOBS`).
- Each configure keeps its answers (autoconf's cache file) under the digest
  of everything that decides them, and the next build that asks the same
  questions takes them from there (`build_tmux.configure`).
- The sources are unpacked and built in `~/.cache/devhub/tools-work` (beside
  the cache), the same for every checkout, so those answers hold across
  worktrees. One build of a target runs at a time (a lock in the cache); a
  second waits, then takes what the first built.
- Each tool's build writes its own log, `tools-work/logs/<target>-<tool>.log`
  (a container's under `tools-work/container-<target>/build/logs/`); the
  console says which target and tool each line is about, what came from the
  cache, how long each build took, and on a failure which tool failed, its
  log and the log's last lines.
- On a Mac, macOS assesses every program before its first run, and configure
  runs thousands of new ones: unless the app the build runs under is listed
  under System Settings > Privacy & Security > Developer Tools, that is most
  of the darwin-arm64 build. The build measures it before it starts and says
  what to turn on (`assessment_hint`; docs/bundled-binaries.md).

## Where each target is built

A target is built natively when it is this machine's, and otherwise in a
container of its own architecture (`tools-build.Dockerfile`: Ubuntu 24.04
with the musl toolchain), by this same script running there. So:

- on a Mac, darwin-arm64 natively, linux-arm64 and linux-x64 in Docker
  (`--platform linux/amd64` runs under Rosetta);
- on Linux, its own architecture natively, the other in Docker (emulated:
  the machine must be able to run the other architecture's binaries, which
  `docker run --privileged --rm tonistiigi/binfmt --install all` sets up);
- on CI, each target on a runner of its own architecture, natively.

darwin-arm64 is built on a Mac only. Each tool's build runs the binary it
made, so there is no cross-compiler anywhere: an emulated container runs
the other architecture's.

    scripts/build_tools.py [TARGET ...]          build (or take from the cache) each target, all at once; default: this machine's
    scripts/build_tools.py ... --out-dir DIR     ... and copy the tarballs into DIR
    scripts/build_tools.py ... --paths-file F    ... and write {"key", "tarballs": {target: path}} to F
    scripts/build_tools.py --print-key           the key of this tree's tools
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
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_bash  # noqa: E402
import build_openssh  # noqa: E402
import build_tmux  # noqa: E402
from build_tmux import REPO_ROOT, TARGETS, host_target  # noqa: E402
from product_metadata import PRODUCT  # noqa: E402

# The tools in each tarball and the version each one's build script pins.
# `product.json` states the same versions (`tmuxVersion`, `bashVersion`,
# `opensshVersion`). The app build checks a tarball's `tools.json` against
# them, and `build_tools_test.py` checks the two statements agree.
TOOLS = {
	"tmux": build_tmux.VERSION,
	"bash": build_bash.VERSION,
	"openssh": build_openssh.OPENSSH.version,
}

# Every file whose bytes decide what is built, relative to the repository,
# as globs, by what reads it: every tool's build ("tools": build_tmux.py
# holds the helpers bash's and OpenSSH's builds import), one tool's own, or
# the tarball that packs them ("tarball"). The key is the digest of them
# all; a tool's key (`tool_key`) is the digest of "tools" and its own. A
# file a build reads that is not here is a build that a cache hit can hand
# on stale; add it here.
INPUTS = {
	"tools": (
		"scripts/build_tmux.py",
		"scripts/check_baseline_cpu.py",
		"scripts/tools-build.Dockerfile",
	),
	"tmux": ("scripts/tmux-patches/*.patch",),
	"bash": ("scripts/build_bash.py",),
	"openssh": ("scripts/build_openssh.py",),
	"tarball": ("scripts/build_tools.py",),
}

# Each tool's build script, which builds it in a process of its own.
MODULES = {"tmux": build_tmux, "bash": build_bash, "openssh": build_openssh}

DOCKERFILE = REPO_ROOT / "scripts" / "tools-build.Dockerfile"

# Docker's name for each Linux target's architecture.
DOCKER_PLATFORMS = {"linux-x64": "linux/amd64", "linux-arm64": "linux/arm64"}


def input_files(groups: Iterable[str] | None = None) -> list[Path]:
	"""Every file `INPUTS` names (or those of `groups`), sorted; a pattern that names none fails."""
	files: set[Path] = set()
	for group in INPUTS if groups is None else groups:
		for pattern in INPUTS[group]:
			matched = [path for path in REPO_ROOT.glob(pattern) if path.is_file()]
			if not matched:
				raise SystemExit(f"build_tools.py: no file matches the tools input {pattern}")
			files.update(matched)
	return sorted(files)


def digest_of(files: list[Path]) -> str:
	"""The digest of files, by path and contents: 20 hex digits."""
	digest = hashlib.sha256()
	for path in files:
		name = path.relative_to(REPO_ROOT).as_posix().encode()
		data = path.read_bytes()
		digest.update(b"%d:%s%d:" % (len(name), name, len(data)))
		digest.update(data)
	return digest.hexdigest()[:20]


def tools_key() -> str:
	"""The digest of every input (`INPUTS`): the name of a build."""
	return digest_of(input_files())


def tool_key(tool: str) -> str:
	"""The digest of the inputs one tool's build reads: the name of that tool's own tarball."""
	return digest_of(input_files(("tools", tool)))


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
	minutes, rest = divmod(int(seconds + 0.5), 60)
	return f"{minutes}m{rest:02d}s" if minutes else f"{rest}s"


def tail(log: Path, lines: int = 40) -> str:
	"""The last lines of a log, indented, to print where the failure is reported."""
	try:
		text = log.read_text(errors="replace").splitlines()[-lines:]
	except OSError as error:
		return f"    (its log cannot be read: {error})"
	return "\n".join(f"    {line}" for line in text)


def tarball_name(target: str, key: str) -> str:
	return f"devhub-tools-{target}-{key}.tar.gz"


def top_level_dir(target: str) -> str:
	return f"devhub-tools-{target}"


def sha256_of(path: Path) -> str:
	return hashlib.sha256(path.read_bytes()).hexdigest()


def pack(key: str, target: str, built: dict[str, Path], out_dir: Path) -> Path:
	"""One tarball: `tools.json` and each tool's tarball, under one directory."""
	top = top_level_dir(target)
	manifest = {
		"key": key,
		"platform": target,
		"tools": {
			tool: {"version": TOOLS[tool], "file": path.name, "sha256": sha256_of(path)}
			for tool, path in built.items()
		},
	}
	out_dir.mkdir(parents=True, exist_ok=True)
	tarball = out_dir / tarball_name(target, key)
	manifest_path = out_dir / f"{top}.tools.json"
	manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
	with tarfile.open(tarball, "w:gz") as archive:
		archive.add(manifest_path, arcname=f"{top}/tools.json")
		for path in built.values():
			archive.add(path, arcname=f"{top}/{path.name}")
	manifest_path.unlink()
	check_layout(tarball, target, key)
	return tarball


def check_layout(tarball: Path, target: str, key: str) -> dict:
	"""Read the tarball back: one directory, `tools.json` of this key, every tool it names.

	The app build checks the same things when it unpacks the tarball; this
	check means a broken tarball never enters the cache.
	"""
	top = top_level_dir(target)
	with tarfile.open(tarball) as archive:
		names = set(archive.getnames())
		roots = {name.split("/", 1)[0] for name in names}
		if roots != {top}:
			raise SystemExit(f"{tarball.name} must hold exactly {top}/, not {sorted(roots)}")
		member = archive.extractfile(f"{top}/tools.json")
		if member is None:
			raise SystemExit(f"{tarball.name} has no {top}/tools.json")
		manifest = json.load(member)
		if manifest.get("key") != key or manifest.get("platform") != target:
			raise SystemExit(
				f"{tarball.name} is {manifest.get('platform')} {manifest.get('key')}, not {target} {key}"
			)
		if set(manifest["tools"]) != set(TOOLS):
			raise SystemExit(f"{tarball.name} holds {sorted(manifest['tools'])}, not {sorted(TOOLS)}")
		for tool, entry in manifest["tools"].items():
			inner = archive.extractfile(f"{top}/{entry['file']}")
			if inner is None:
				raise SystemExit(f"{tarball.name} names {entry['file']} and does not hold it")
			if hashlib.sha256(inner.read()).hexdigest() != entry["sha256"]:
				raise SystemExit(f"{tarball.name}: {entry['file']} is not the sha256 tools.json states")
			if entry["version"] != TOOLS[tool]:
				raise SystemExit(f"{tarball.name}: {tool} {entry['version']}, not {TOOLS[tool]}")
	return manifest


def part_path(cache: Path, target: str, tool: str) -> Path:
	"""Where one tool's own tarball of its current inputs is kept in the cache."""
	os_name, _, arch = target.partition("-")
	name = MODULES[tool].tarball_name(os_name, arch, TOOLS[tool])
	return cache / "parts" / f"{target}-{tool}-{tool_key(tool)}" / name


def cached_part(cache: Path, target: str, tool: str) -> Path | None:
	"""One tool's tarball from the cache, read back; None when it is not there or unreadable."""
	path = part_path(cache, target, tool)
	if not path.is_file():
		return None
	try:
		MODULES[tool].check_layout(path)
	except (SystemExit, tarfile.TarError, OSError, KeyError, ValueError) as error:
		say(f"{target}: the cached {path.name} is unreadable ({error}); building {tool} again")
		shutil.rmtree(path.parent, ignore_errors=True)
		return None
	return path


class ToolFailed(Exception):
	def __init__(self, target: str, tool: str, why: str, log: Path) -> None:
		super().__init__(f"{target}'s {tool} {why}. Its log: {log}\n  The log's last lines:\n{tail(log)}")


def build_tool(target: str, tool: str, cache: Path, work: Path, jobs: int) -> Path:
	"""One tool of this machine's target, by its build script in a process of its own, into the cache."""
	logs = work / "logs"
	logs.mkdir(parents=True, exist_ok=True)
	log = logs / f"{target}-{tool}.log"
	staging = Path(tempfile.mkdtemp(prefix=f".{target}-{tool}-", dir=cache / "parts"))
	env = dict(os.environ)
	env[build_tmux.MAKE_JOBS_VARIABLE] = str(jobs)
	env[build_tmux.CONFIGURE_CACHE_VARIABLE] = str(work / "configure")
	env["PYTHONUNBUFFERED"] = "1"
	script = Path(MODULES[tool].__file__ or "").resolve()
	started = time.monotonic()
	try:
		with log.open("w") as output:
			ran = subprocess.run(
				[sys.executable, str(script), target, "--out-dir", str(staging), "--work-dir", str(work / f"{tool}-build")],
				stdout=output,
				stderr=subprocess.STDOUT,
				stdin=subprocess.DEVNULL,
				env=env,
			)
		if ran.returncode != 0:
			raise ToolFailed(target, tool, f"failed (exit {ran.returncode}) after {took(time.monotonic() - started)}", log)
		final = part_path(cache, target, tool)
		built = staging / final.name
		if not built.is_file():
			raise ToolFailed(target, tool, f"ended without writing {final.name}", log)
		try:
			MODULES[tool].check_layout(built)
		except SystemExit as error:
			raise ToolFailed(target, tool, f"wrote a tarball that does not read back ({error})", log) from None
		# Renamed into the cache whole, so an interrupted build never leaves
		# half a tarball under the name a later build takes.
		shutil.rmtree(final.parent, ignore_errors=True)
		staging.replace(final.parent)
	finally:
		shutil.rmtree(staging, ignore_errors=True)
	say(f"{target}: {tool} built in {took(time.monotonic() - started)}")
	return final


def first_run_delay(runs: int = 3) -> tuple[float, float] | None:
	"""On a Mac: how long a just-linked program takes to start, the first time and the second.

	None where it cannot be measured (not a Mac, no `cc`).
	"""
	if platform.system() != "Darwin" or shutil.which("cc") is None:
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


def assessment_hint(delay: tuple[float, float] | None) -> str | None:
	"""What to do when macOS assesses every new program before it runs, or None when it does not."""
	if delay is None:
		return None
	first, again = delay
	if first - again < 0.03 or first < 3 * again:
		return None
	return (
		f"darwin-arm64: a program linked just now took {first * 1000:.0f} ms to start the first time "
		f"and {again * 1000:.0f} ms the second. macOS is assessing every new program before it runs, "
		"and configure links and runs thousands of them, so this build will be several times slower "
		"than it needs to be.\n"
		"  To stop it: System Settings > Privacy & Security > Developer Tools, add the app this build "
		"runs under and turn it on: DevHub when it runs in a DevHub terminal (or from an Agent in "
		"DevHub), otherwise the terminal app it runs in (Terminal, iTerm, ...). If there is no "
		"Developer Tools there, `sudo spctl developer-mode enable-terminal` adds it. Then quit and "
		"reopen that app and run the build again (docs/bundled-binaries.md)."
	)


def build_here(target: str, key: str, cache: Path, work: Path, at_once: int = 1) -> Path:
	"""This machine's target, built natively: its three tools at once, each from the cache when it is there."""
	parts: dict[str, Path] = {}
	missing: list[str] = []
	for tool in TOOLS:
		cached = cached_part(cache, target, tool)
		if cached is None:
			missing.append(tool)
		else:
			parts[tool] = cached
	if not missing:
		say(f"{target}: each tool from the cache ({cache / 'parts'}); packing them")
	else:
		hint = assessment_hint(first_run_delay())
		if hint is not None:
			say(hint)
		(cache / "parts").mkdir(parents=True, exist_ok=True)
		# Every tool of every target being built (`at_once` targets) shares
		# the CPUs. configure runs on one CPU at a time and make on as many as
		# it is given, and most of the time the builds are configuring: each
		# make is given twice its share, so one that runs while the others
		# configure is not left with one CPU.
		chains = len(missing) * at_once
		jobs = max(2, -(-2 * build_tmux.available_cpus() // chains))
		reused = [tool for tool in TOOLS if tool in parts]
		say(
			f"{target}: building {', '.join(missing)} here, at once (make -j{jobs} each; "
			f"logs: {work / 'logs'}/{target}-<tool>.log)"
			+ (f"; {', '.join(reused)} from the cache" if reused else "")
		)
		failures: list[str] = []
		with ThreadPoolExecutor(max_workers=len(missing)) as pool:
			running = {tool: pool.submit(build_tool, target, tool, cache, work, jobs) for tool in missing}
			for tool, future in running.items():
				try:
					parts[tool] = future.result()
				except ToolFailed as error:
					failures.append(str(error))
				except (OSError, subprocess.SubprocessError) as error:
					failures.append(f"{target}'s {tool} could not be built: {error}")
		if failures:
			raise SystemExit(
				"build_tools.py: " + "\n".join(failures)
				+ "\n  The tools that were built are in the cache: running the build again builds only the ones that failed."
			)
	# Packed beside the cache and renamed into it, so an interrupted build
	# never leaves half a tarball under the name a later build takes.
	staging = Path(tempfile.mkdtemp(prefix=f".{target}-", dir=cache))
	try:
		packed = pack(key, target, {tool: parts[tool] for tool in TOOLS}, staging)
		tarball = cache / packed.name
		packed.replace(tarball)
	finally:
		shutil.rmtree(staging, ignore_errors=True)
	return tarball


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


def build_in_container(target: str, key: str, cache: Path, work: Path, at_once: int) -> Path:
	"""A Linux target of another architecture: this script, run in a container of its own."""
	docker = shutil.which("docker")
	if docker is None:
		raise docker_fails(target, "`docker` is not on the PATH")
	asked = subprocess.run([docker, "info", "--format", "{{.ServerVersion}}"], capture_output=True, text=True)
	if asked.returncode != 0:
		raise docker_fails(target, f"the Docker daemon does not answer ({asked.stderr.strip() or asked.stdout.strip()})")
	docker_platform = DOCKER_PLATFORMS[target]
	# Named by the Dockerfile alone, so a new key with the same container
	# reuses the image Docker already has.
	image = f"devhub-tools-build:{sha256_of(DOCKERFILE)[:16]}-{target}"
	container_work = work / f"container-{target}"
	logs = work / "logs"
	logs.mkdir(parents=True, exist_ok=True)
	log = logs / f"{target}.log"
	say(
		f"{target}: building in a container ({docker_platform}, {image}); log: {log}, "
		f"each tool's: {container_work / 'build' / 'logs'}"
	)
	output = log.open("w")
	proxies = [arg for name in PASSED_VARIABLES if name in os.environ for arg in ("--build-arg", name)]
	with DOCKERFILE.open("rb") as dockerfile:
		built_image = subprocess.run(
			[docker, "build", "--platform", docker_platform, "--tag", image, *proxies, "-"],
			stdin=dockerfile,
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
			"python3", "/src/scripts/build_tools.py", target, "--cache-dir", "/cache", "--work-dir", "/work/build",
			# This process holds the target's lock, on the same file.
			"--locked",
			"--targets-at-once", str(at_once),
		],
		stdin=subprocess.DEVNULL,
		stdout=output,
		stderr=subprocess.STDOUT,
	)
	output.close()
	if ran.returncode != 0:
		raise SystemExit(
			f"build_tools.py: {target}'s build in its container failed (exit {ran.returncode}). "
			f"Its log: {log} (each tool's: {container_work / 'build' / 'logs'})\n"
			f"  The log's last lines:\n{tail(log)}"
		)
	tarball = cache / tarball_name(target, key)
	if not tarball.is_file():
		raise SystemExit(f"build_tools.py: {target}'s container ended without writing {tarball}")
	return tarball


def from_cache(target: str, key: str, cache: Path) -> Path | None:
	"""`target`'s tarball of `key` from the cache, read back; None when it is not there."""
	cached = cache / tarball_name(target, key)
	if not cached.is_file():
		return None
	try:
		check_layout(cached, target, key)
	except (SystemExit, tarfile.TarError, OSError, KeyError, ValueError) as error:
		say(f"{target}: the cached {cached.name} is unreadable ({error}); building it again")
		cached.unlink()
		return None
	return cached


@contextmanager
def target_lock(cache: Path, target: str) -> Iterator[None]:
	"""One build of `target` at a time on this machine, whichever checkout runs it."""
	locks = cache / "locks"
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


def build(target: str, key: str, cache: Path, work: Path, at_once: int) -> Path:
	"""`target`'s tarball of `key`, built (here or in a container)."""
	cache.mkdir(parents=True, exist_ok=True)
	if target == host_target():
		return build_here(target, key, cache, work, at_once)
	if not target.startswith("linux-"):
		raise SystemExit(
			f"build_tools.py: {target}'s tools build on a Mac only, not on {host_target()} "
			"(there is no container for macOS)"
		)
	return build_in_container(target, key, cache, work, at_once)


def ensure(target: str, key: str, cache: Path, work: Path, locked: bool, at_once: int) -> Path:
	"""`target`'s tarball of `key`: from the cache, or built, under the target's lock."""
	cached = from_cache(target, key, cache)
	if cached is not None:
		say(f"{target}: from the cache ({cached})")
		return cached
	if locked:
		return build(target, key, cache, work, at_once)
	started = time.monotonic()
	with target_lock(cache, target):
		# Another build may have made it while this one waited.
		cached = from_cache(target, key, cache)
		if cached is not None:
			say(f"{target}: from the cache, built meanwhile by another build ({cached})")
			return cached
		tarball = build(target, key, cache, work, at_once)
	say(f"{target}: built in {took(time.monotonic() - started)}")
	return tarball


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
		help="print the key of this tree's tools (the digest of INPUTS) and exit",
	)
	parser.add_argument("--out-dir", type=Path, help="also copy each tarball into this directory")
	parser.add_argument(
		"--paths-file",
		type=Path,
		help='write {"key", "tarballs": {target: path in the cache}} to this file',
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
	key = tools_key()
	if args.print_key:
		print(key)
		return 0
	unknown = [target for target in args.targets if target not in TARGETS]
	if unknown:
		parser.error(f"no such target: {', '.join(unknown)} (the targets are {', '.join(TARGETS)})")
	check_pins()
	cache = (args.cache_dir or cache_dir()).resolve()
	work = (args.work_dir or default_work_dir(cache)).resolve()
	targets = list(dict.fromkeys(args.targets or [host_target()]))
	say(f"DevHub tools {key} for {', '.join(targets)} (built on {host_target()}, {platform.platform()})")
	started = time.monotonic()
	at_once = args.targets_at_once or max(1, sum(from_cache(target, key, cache) is None for target in targets))
	tarballs: dict[str, Path] = {}
	failures: list[str] = []
	# Every target at once: this machine's natively, each Linux one in its
	# own container. A failure is reported once the others are done, and what
	# they built stays in the cache.
	with ThreadPoolExecutor(max_workers=len(targets)) as pool:
		running = {target: pool.submit(ensure, target, key, cache, work, args.locked, at_once) for target in targets}
		for target, future in running.items():
			try:
				tarballs[target] = future.result()
			except SystemExit as error:
				failures.append(str(error.code))
			except (OSError, subprocess.SubprocessError) as error:
				failures.append(f"build_tools.py: {target}'s tools could not be built: {error}")
	if failures:
		built = ", ".join(tarballs) or "none"
		raise SystemExit(
			"\n".join(failures)
			+ f"\nbuild_tools.py: {len(failures)} of {len(targets)} targets failed (above); "
			f"done: {built}. Running it again builds only what failed."
		)
	for target in targets:
		tarball = tarballs[target]
		say(f"{target}: {tarball.name}, {tarball.stat().st_size / 1e6:.1f} MB")
		if args.out_dir is not None:
			args.out_dir.mkdir(parents=True, exist_ok=True)
			shutil.copyfile(tarball, args.out_dir / tarball.name)
	say(f"DevHub tools {key}: {', '.join(targets)} in {took(time.monotonic() - started)}")
	if args.paths_file is not None:
		args.paths_file.write_text(
			json.dumps({"key": key, "tarballs": {target: str(tarballs[target]) for target in targets}}, indent=2)
			+ "\n"
		)
	return 0


if __name__ == "__main__":
	sys.exit(main())
