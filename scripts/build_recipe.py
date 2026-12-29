#!/usr/bin/env python3
"""What one tool's build is, as data, and the only code that performs it.

tmux, bash and OpenSSH each have a build script (`build_tmux.py`,
`build_bash.py`, `build_openssh.py`) that builds nothing: its
`recipe(target)` returns a `Recipe`, which states every file the build
starts from (by sha256, or as text), the environment, every command in order,
what goes in the tarball and what is checked first. `perform` runs a recipe,
and there is nothing else that builds a tool.

## The key

A built tool is kept under its key (`key`), the digest of

- the recipe, whole: every field of every step;
- this file, which performs it (packing and checking included), without its
  comments and docstrings (`code_of`);
- what the recipe is performed in, which `build_tools.py` adds: for Linux, the
  container's Dockerfile, without its comments.

So a step cannot be run and be missing from the key: `perform` is given the
recipe and a `Machine` and nothing else, and it reads its commands, its files
and its environment from the recipe, which is what the digest is made of. And
nothing that is not run is in the key: a comment, how a file is downloaded,
how builds are run side by side, what they print. `build_recipe_test.py`
holds both ends: every field moves the key, a comment does not, a file or a
variable the recipe does not name never reaches a command, and this file
imports the standard library alone and never reads the environment itself.

A recipe is the same on every machine: a Mac names the build a Linux runner
made. So it holds no path of this machine and nothing asked of it. Places are
written `{src}`, `{prefix}`, ... (`PLACES`, and `{jobs}`), and are filled in as it
is performed.

What may differ between two machines building one recipe is `Machine`, and
the compiler and the OS packages it finds there; those were never in the key.
"""

from __future__ import annotations

import ast
import hashlib
import io
import json
import platform
import re
import shutil
import subprocess
import tarfile
import tokenize
from collections.abc import Mapping
from contextlib import AbstractContextManager
from dataclasses import dataclass, field, fields, is_dataclass
from pathlib import Path
from typing import Callable, Optional, TextIO

# Where a recipe is performed, each a directory of the tool's own, empty when
# the build starts: an object, a header or a library of an earlier build is
# never there to be taken for this one's.
#
#   pinned  the recipe's `pins`, each checked against its sha256
#   files   the recipe's `files`
#   src     where the archives are unpacked and built
#   prefix  where the libraries are installed for the tool to link
#   stage   the tarball's contents
PLACES = ("pinned", "files", "src", "prefix", "stage")

# The variables of the machine a command is given beside the recipe's own:
# where its programs and scratch files are, and on a Mac which SDK. Every
# other variable stays out, so that one set in somebody's shell (CFLAGS, LIBS,
# TERMINFO, ...) decides nothing.
INHERITED = ("PATH", "HOME", "TMPDIR", "DEVELOPER_DIR", "SDKROOT")
# Of those, the ones no configure's answers depend on.
UNASKED = ("HOME", "TMPDIR")


class BuildFailed(Exception):
	"""A build that did not make what its recipe says, and why."""


@dataclass(frozen=True)
class Machine:
	"""What differs between two machines (or two runs) building the same recipe."""

	# Where `PLACES` are made, and where `pins` are read from.
	work: Path
	downloads: Path
	# Where the tarball is written.
	out: Path
	# The values of `INHERITED` here.
	variables: Mapping[str, str]
	# The `-j` of every make.
	jobs: int
	# Where configure's answers are kept between builds; None keeps none.
	answers: Optional[Path]
	log: TextIO
	# Entered around each step, given its package and its phase.
	step: Callable[[str, str], AbstractContextManager]


@dataclass(frozen=True)
class Unpack:
	"""One pinned archive, unpacked into `{src}`."""

	package: str
	archive: str
	phase: str = "unpack"

	def perform(self, build: Build) -> None:
		with tarfile.open(build.place(f"{{pinned}}/{self.archive}")) as tar:
			safe_extractall(tar, build.place("{src}"))


@dataclass(frozen=True)
class Replace:
	"""`old` in one file, which must be there exactly once, becomes `new`."""

	package: str
	file: str
	old: str
	new: str
	phase: str = "patch"

	def perform(self, build: Build) -> None:
		path = build.place(self.file)
		text = path.read_text(encoding="utf-8")
		if text.count(self.old) != 1:
			raise BuildFailed(
				f"{path} holds {self.old.strip()!r} {text.count(self.old)} times, not once: "
				"what this build changes in it is not there as the recipe says"
			)
		path.write_text(text.replace(self.old, self.new), encoding="utf-8")


@dataclass(frozen=True)
class Run:
	"""One command."""

	package: str
	phase: str
	argv: tuple[str, ...]
	cwd: str = "{src}"
	# Beside the recipe's environment, for this command alone.
	environment: Mapping[str, str] = field(default_factory=dict)
	# The file its output is written to, when it is not the log.
	stdout: Optional[str] = None

	def perform(self, build: Build) -> None:
		if self.stdout is None:
			build.run(self.argv, self.cwd, self.environment)
			return
		path = build.place(self.stdout)
		path.parent.mkdir(parents=True, exist_ok=True)
		with path.open("w") as output:
			build.run(self.argv, self.cwd, self.environment, output)


@dataclass(frozen=True)
class Configure:
	"""A `./configure`, given the answers it found last time when they still hold.

	An autoconf configure keeps its answers in a cache file (`--cache-file`)
	and takes them from there the next time. They are kept under the digest of
	everything that decides them: the configure script, its arguments, its
	environment, the machine's PATH and SDK, the toolchain
	(`toolchain_identity`), and every step of the recipe before this one,
	because a configure asks about the libraries built before it into the
	prefix (OpenSSH's about LibreSSL's): a LibreSSL built another way leaves
	OpenSSH's configure as it was and may change its answers. So they are
	reused only where asking again would give the same answers. A configure
	that fails on kept answers is run again without them, and they are dropped.

	A configure that is not autoconf's (zlib's, which refuses an option it
	does not know) is run as it is.
	"""

	package: str
	argv: tuple[str, ...]
	cwd: str
	phase: str = "configure"

	def perform(self, build: Build) -> None:
		tree = build.place(self.cwd)
		script = (tree / "configure").read_bytes()
		store = build.machine.answers
		# GNU's autoconf says "GNU Autoconf"; ncurses' own (Thomas Dickey's) says "Autoconf".
		if store is None or re.search(rb"Generated by (GNU )?Autoconf", script) is None:
			build.run(self.argv, self.cwd)
			return
		environment = build.environment()
		asked = [
			build.history.hexdigest(),
			hashlib.sha256(script).hexdigest(),
			[build.expand(word) for word in self.argv],
			{name: value for name, value in environment.items() if name not in UNASKED},
			build.toolchain_identity(),
		]
		kept = store / f"{tree.name}-{digest(asked)}.cache"
		local = tree / "config.cache"
		local.unlink(missing_ok=True)
		argv = (*self.argv, f"--cache-file={local}")
		if kept.is_file():
			build.say(f"  (configure's answers from {kept})")
			shutil.copyfile(kept, local)
			try:
				build.run(argv, self.cwd)
			except BuildFailed:
				build.say(f"  configure failed on the answers in {kept}; asking again without them")
				kept.unlink(missing_ok=True)
				local.unlink(missing_ok=True)
				build.run(argv, self.cwd)
		else:
			build.run(argv, self.cwd)
		if local.is_file():
			store.mkdir(parents=True, exist_ok=True)
			partial = kept.with_suffix(".part")
			shutil.copyfile(local, partial)
			partial.replace(kept)


@dataclass(frozen=True)
class Static:
	"""Refuse a Linux binary `file` does not call statically linked.

	What is caught is a build that linked against the machine it was built on:
	a failure that shows up weeks later, on someone else's host.
	"""

	file: str
	phase: str = "check"

	def perform(self, build: Build) -> None:
		described = build.ask("file", str(build.place(self.file))).strip()
		build.say(f"  {described}")
		if "statically linked" not in described:
			raise BuildFailed(
				f"{self.file} is not statically linked:\n  {described}\n"
				"It would need this machine's libc on every host it is installed "
				"on, which is the one thing this build exists to avoid."
			)


@dataclass(frozen=True)
class SystemOnly:
	"""Refuse a macOS binary that loads a library from outside the OS.

	macOS has no static libc, so its binaries are dynamic; but a Homebrew
	`libevent` found by a configure would make a tmux that works on the Mac
	that built it and on no other.
	"""

	file: str
	phase: str = "check"

	def perform(self, build: Build) -> None:
		foreign = libraries_outside_macos(build.ask("otool", "-L", str(build.place(self.file))))
		if foreign:
			raise BuildFailed(
				f"{self.file} loads libraries from outside macOS:\n  "
				+ "\n  ".join(foreign)
				+ "\nIt would run only on the Mac that built it."
			)


@dataclass(frozen=True)
class Loads:
	"""Refuse a Linux binary that loads a library, or needs a glibc, the recipe does not name."""

	file: str
	# Patterns of the sonames it may load (`ldd` lists what those load in turn, too).
	libraries: tuple[str, ...]
	# The newest `GLIBC_x.y` symbol version it may need.
	glibc: tuple[int, int]
	phase: str = "check"

	def perform(self, build: Build) -> None:
		binary = str(build.place(self.file))
		foreign = foreign_libraries(build.ask("ldd", binary), self.libraries)
		if foreign:
			raise BuildFailed(
				f"{self.file} loads libraries its recipe does not name:\n  "
				+ "\n  ".join(foreign)
				+ "\nEverything else is linked in; another library is one this "
				"build never checksummed."
			)
		newest = max(
			tuple(int(part) for part in version.split("."))
			for version in re.findall(r"GLIBC_([0-9.]+)", build.ask("objdump", "-T", binary))
		)
		needs, held = (".".join(map(str, version)) for version in (newest, self.glibc))
		if newest > self.glibc:
			raise BuildFailed(
				f"{self.file} needs GLIBC_{needs}, newer than the GLIBC_{held} it is held to: "
				"the runner's glibc moved."
			)
		build.say(f"  {self.file}: the named libraries only, GLIBC_{needs} at most")


@dataclass(frozen=True)
class Baseline:
	"""Refuse a Linux binary holding an instruction a baseline CPU lacks (SIGILL)."""

	file: str
	# As `platform.machine()` says it: x86_64 or aarch64.
	machine: str
	phase: str = "check"

	def perform(self, build: Build) -> None:
		listing = build.ask("objdump", "-d", "--no-show-raw-insn", str(build.place(self.file)))
		bad = baseline_violations(listing, self.machine)
		if bad:
			raise BuildFailed(
				f"{self.file} contains instructions beyond the baseline CPU "
				f"({len(bad)}, first: {bad[0]!r}). It would die with SIGILL on an old "
				"host (e.g. a Celeron without AVX)."
			)
		build.say(f"  {self.file}: baseline CPU instructions only")


@dataclass(frozen=True)
class Answers:
	"""Run a program that was built, with an empty environment, and read what it says.

	Each pattern must match all of that stream, its ends stripped; a stream
	with none is not read.
	"""

	argv: tuple[str, ...]
	stdout: Optional[str] = None
	stderr: Optional[str] = None
	phase: str = "check"

	def perform(self, build: Build) -> None:
		argv = [build.expand(word) for word in self.argv]
		ran = subprocess.run(argv, env={}, stdin=subprocess.DEVNULL, capture_output=True, text=True)
		said = f"{ran.stdout}{ran.stderr}".strip()
		build.say(f"  $ {' '.join(argv)}\n  {said}")
		if ran.returncode != 0:
			raise BuildFailed(f"`{' '.join(self.argv)}` ended with {ran.returncode}: {said!r}")
		for stream, pattern, text in (("stdout", self.stdout, ran.stdout), ("stderr", self.stderr, ran.stderr)):
			if pattern is not None and re.fullmatch(pattern, text.strip(), re.DOTALL) is None:
				raise BuildFailed(
					f"`{' '.join(self.argv)}` says {text.strip()!r} on {stream}, where the recipe expects {pattern!r}"
				)


@dataclass(frozen=True)
class Entry:
	"""What one name in the tarball is: a file and its mode, or a directory with all it holds."""

	source: str
	mode: Optional[int] = None


@dataclass(frozen=True)
class Recipe:
	"""Everything that is done to build one tool for one target."""

	tool: str
	target: str
	version: str
	# {file name: sha256} of every upstream file the build reads, as `{pinned}/<name>`.
	pins: Mapping[str, str]
	# {file name: contents} of every file of DevHub's own it reads, as `{files}/<name>`.
	files: Mapping[str, str]
	# The variables of every command, beside `INHERITED`.
	environment: Mapping[str, str]
	steps: tuple
	# {name in the tarball: what it is}
	contents: Mapping[str, Entry]
	# Run on `{stage}`, before it is packed.
	checks: tuple

	@property
	def top(self) -> str:
		"""The single directory inside the tarball.

		One, so that the install can unpack with `tar --strip-components 1` into
		`~/.devhub-server/<tool>/<version>/` and know what it got.
		"""
		return f"devhub-{self.tool}-{self.target}"

	@property
	def tarball(self) -> str:
		return f"{self.top}-{self.version}.tar.gz"


class Build:
	"""One recipe being performed on one machine: what a step is given to work with."""

	def __init__(self, recipe: Recipe, machine: Machine) -> None:
		self.recipe = recipe
		self.machine = machine
		self.values = {name: str(machine.work / name) for name in PLACES}
		self.values["jobs"] = str(machine.jobs)
		# Of the steps done so far, for the answers of the next configure.
		self.history = hashlib.sha256()

	def expand(self, text: str) -> str:
		"""`text` with every `{place}` filled in; one that is no place is a mistake in the recipe."""
		return re.sub(r"\{(\w+)\}", lambda match: self.values[match[1]], text)

	def place(self, text: str) -> Path:
		return Path(self.expand(text))

	def say(self, line: str) -> None:
		print(line, file=self.machine.log, flush=True)

	def environment(self, more: Mapping[str, str] = {}) -> dict[str, str]:
		"""All a command is given: the machine's `INHERITED`, and the recipe's own."""
		inherited = {name: self.machine.variables[name] for name in INHERITED if name in self.machine.variables}
		stated = {name: self.expand(value) for name, value in {**self.recipe.environment, **more}.items()}
		return {**inherited, **stated}

	def run(
		self,
		argv: tuple[str, ...],
		cwd: str,
		more: Mapping[str, str] = {},
		output: Optional[TextIO] = None,
	) -> None:
		command = [self.expand(word) for word in argv]
		self.say(f"  $ {' '.join(command)}")
		ran = subprocess.run(
			command,
			cwd=self.place(cwd),
			env=self.environment(more),
			stdin=subprocess.DEVNULL,
			stdout=output or self.machine.log,
			stderr=self.machine.log,
		)
		if ran.returncode != 0:
			raise BuildFailed(f"`{' '.join(argv)}` in {cwd} ended with {ran.returncode}")

	def ask(self, *argv: str) -> str:
		"""What one of the machine's programs prints about a binary that was built."""
		ran = subprocess.run(
			argv, env=self.environment(), stdin=subprocess.DEVNULL, capture_output=True, text=True
		)
		if ran.returncode != 0:
			raise BuildFailed(f"`{' '.join(argv)}` ended with {ran.returncode}: {ran.stderr.strip()}")
		return ran.stdout

	def toolchain_identity(self) -> list[str]:
		"""What else decides a configure's answers: the compiler, the OS and its packages.

		So a new compiler, a macOS update or a changed package set asks every
		question again.
		"""
		environment = self.environment()
		parts = [platform.platform(), platform.machine()]
		for command in (
			[environment["CC"], "--version"],
			["xcrun", "--show-sdk-path"],
			["xcrun", "--show-sdk-version"],
			["sw_vers", "-buildVersion"],
			["dpkg-query", "-W", "-f", "${Package} ${Version}\\n"],
		):
			if shutil.which(command[0], path=environment.get("PATH")) is None:
				continue
			answered = subprocess.run(
				command, env=environment, stdin=subprocess.DEVNULL, capture_output=True, text=True
			)
			parts.append(f"{command} {answered.returncode} {answered.stdout} {answered.stderr}")
		return parts


def perform(recipe: Recipe, machine: Machine) -> Path:
	"""Build `recipe` from nothing but itself, and return its tarball."""
	build = Build(recipe, machine)
	with machine.step(recipe.tool, "prepare"):
		for name in PLACES:
			shutil.rmtree(machine.work / name, ignore_errors=True)
			(machine.work / name).mkdir(parents=True)
		for name, pin in recipe.pins.items():
			data = (machine.downloads / name).read_bytes()
			if hashlib.sha256(data).hexdigest() != pin:
				raise BuildFailed(f"{machine.downloads / name} is not the {name} pinned as {pin}")
			(machine.work / "pinned" / name).write_bytes(data)
		for name, text in recipe.files.items():
			(machine.work / "files" / name).write_text(text, encoding="utf-8")
	build.history.update(digest([recipe.pins, recipe.files, recipe.environment]).encode())
	for step in recipe.steps:
		with machine.step(step.package, step.phase):
			step.perform(build)
		build.history.update(digest(step).encode())
	with machine.step(recipe.tool, "check"):
		stage(build)
		refuse_machine_paths(build)
		for check in recipe.checks:
			check.perform(build)
	with machine.step(recipe.tool, "pack"):
		return pack(build)


def stage(build: Build) -> None:
	"""Lay out what the tarball holds, each file with the mode the recipe gives it.

	The mode matters: Python's tarfile carries the mode of the file it read,
	and a tmux that arrives without its executable bit is an install that fails
	on the machine rather than here.
	"""
	for name, entry in build.recipe.contents.items():
		source = build.place(entry.source)
		target = build.place(f"{{stage}}/{name}")
		target.parent.mkdir(parents=True, exist_ok=True)
		if not source.exists():
			raise BuildFailed(f"the build made no {entry.source}")
		if entry.mode is None:
			shutil.copytree(source, target)
		else:
			shutil.copy2(source, target)
			target.chmod(entry.mode)


def refuse_machine_paths(build: Build) -> None:
	"""Refuse a tarball any file of which names a directory of the machine it was built on.

	Such a path says on every machine who built the file and where. And where
	a program looks for a configuration or a database there, it reads whatever
	somebody has put at that path. It is asked of every file of every recipe,
	here, so that no recipe can leave it out.
	"""
	work = build.machine.work
	own = {str(work), str(work.resolve())}
	home = build.machine.variables.get("HOME", "").rstrip("/")
	if home:
		own.update((f"{home}/", f"{Path(home).resolve()}/"))
	named = re.compile(b"(?:" + b"|".join(re.escape(path.encode()) for path in sorted(own)) + rb")[\x20-\x7e]*")
	stage_root = build.place("{stage}")
	found = []
	for path in sorted(stage_root.rglob("*")):
		if path.is_file():
			said = sorted({match.decode("ascii", "replace") for match in named.findall(path.read_bytes())})
			found += [f"{path.relative_to(stage_root)}: {text}" for text in said]
	if not found:
		build.say("  no file names a directory of this machine")
		return
	build.say("  paths of this machine:\n    " + "\n    ".join(found))
	raise BuildFailed(
		f"what was built names directories of the machine it was built on, {len(found)} in all (the log has "
		"every one), the first:\n  " + "\n  ".join(found[:5]) + "\n"
		"Where a program looks for a file comes from an option of its configure (`--prefix`, `--sysconfdir`, "
		"...): state a system directory there, one that only root writes. The path of a source or an object is "
		"debug information: `build_tmux.environment` states the flags that keep it out, so the package that "
		"left it in was compiled without them."
	)


def without_owner(member: tarfile.TarInfo) -> tarfile.TarInfo:
	"""A tarball's entry without the account it was packed by, which `tarfile` puts in each by name."""
	member.uid = member.gid = 0
	member.uname = member.gname = ""
	return member


def pack(build: Build) -> Path:
	"""Gzip the staged tree under its single top-level directory, and read it back."""
	recipe, machine = build.recipe, build.machine
	machine.out.mkdir(parents=True, exist_ok=True)
	tarball = machine.out / recipe.tarball
	tarball.unlink(missing_ok=True)
	with tarfile.open(tarball, "w:gz") as archive:
		archive.add(build.place("{stage}"), arcname=recipe.top, filter=without_owner)
	check_tarball(tarball, recipe)
	build.say(f"  {tarball.name}: {tarball.stat().st_size / 1e6:.1f} MB")
	return tarball


def check_tarball(tarball: Path, recipe: Recipe) -> None:
	"""Read a tarball back and refuse one that is not what the recipe packs.

	The install unpacks with `tar --strip-components 1` and runs
	`<dir>/bin/<tool>`. Every one of those is a name, and a name is exactly the
	kind of thing that is easy to change here and impossible to notice until a
	host reports that a file it will not identify is missing. So a tarball is
	opened after it is written, and again whenever it is taken from the cache.
	"""
	with tarfile.open(tarball) as archive:
		members = {member.name: member for member in archive.getmembers()}
	roots = {name.split("/", 1)[0] for name in members}
	if roots != {recipe.top}:
		raise BuildFailed(
			f"{tarball.name} has the top-level entries {sorted(roots)}, not {recipe.top} alone; "
			"the install moves exactly one directory into place."
		)
	for name, entry in recipe.contents.items():
		path = f"{recipe.top}/{name}"
		member = members.get(path)
		if entry.mode is None:
			if not any(other.startswith(f"{path}/") and members[other].isfile() for other in members):
				raise BuildFailed(f"{tarball.name} has nothing in {path}/")
		elif member is None or not member.isfile():
			raise BuildFailed(f"{tarball.name} has no {path}")
		elif member.mode != entry.mode:
			raise BuildFailed(f"{path} is mode {member.mode:o}, not {entry.mode:o}")


def safe_extractall(tar: tarfile.TarFile, into: Path) -> None:
	"""Extract `tar` into `into`, refusing anything that would land outside it.

	Python's `filter="data"` does this, but only from 3.12 (and some 3.8-3.11
	patch releases); macOS's own `/usr/bin/python3` (3.9) lacks it, and that
	is the python a Mac build finds. Where it exists it is used; elsewhere the
	same checks are made here: no absolute or `..` paths, no device files, and
	no link pointing outside the tree.
	"""
	if hasattr(tarfile, "data_filter"):
		tar.extractall(into, filter="data")
		return
	root = into.resolve()

	def inside(path: Path) -> bool:
		return path == root or root in path.parents

	for member in tar.getmembers():
		target = (root / member.name).resolve()
		if Path(member.name).is_absolute() or not inside(target):
			raise BuildFailed(f"archive member escapes the tree: {member.name}")
		if member.isdev() or member.isfifo():
			raise BuildFailed(f"archive member is a device or fifo: {member.name}")
		if member.issym() or member.islnk():
			base = target.parent if member.issym() else root
			if Path(member.linkname).is_absolute() or not inside((base / member.linkname).resolve()):
				raise BuildFailed(f"archive link escapes the tree: {member.name} -> {member.linkname}")
	tar.extractall(into)


def foreign_libraries(ldd_output: str, allowed: tuple[str, ...]) -> list[str]:
	"""The libraries `ldd` lists whose soname no pattern of `allowed` matches."""
	foreign = []
	for line in ldd_output.splitlines():
		name = Path(line.strip().split(" ", 1)[0]).name
		if name and not any(re.fullmatch(pattern, name) for pattern in allowed):
			foreign.append(line.strip())
	return foreign


def libraries_outside_macos(otool_output: str) -> list[str]:
	"""The dylibs `otool -L` lists that a stock macOS does not have.

	`/System/Library`, not `/System`: the person's own files are under
	`/System/Volumes/Data`, too.
	"""
	listed = [line.strip().split(" ", 1)[0] for line in otool_output.splitlines()[1:]]
	return [name for name in listed if name and not name.startswith(("/usr/lib/", "/System/Library/"))]


# x86-64: any instruction on a ymm/zmm register or an AVX-512 mask register;
# a v-prefixed (VEX/EVEX) instruction on an xmm register, which is AVX even
# at 128 bits (VMX's vmcall, vmread... take no xmm operand); and BMI1/BMI2.
_X86_WIDE = re.compile(r"%[yz]mm\d+|%k[0-7]\b")
_X86_XMM = re.compile(r"%xmm\d+")
_X86_BMI = {
	"andn", "bextr", "blsi", "blsmsk", "blsr", "bzhi",
	"mulx", "pdep", "pext", "rorx", "sarx", "shlx", "shrx",
}
# aarch64: ARMv8.1 LSE atomics and ARMv8.3 RCpc loads.
_A64 = re.compile(
	r"^(ldadd|ldclr|ldeor|ldset|ldsmax|ldsmin|ldumax|ldumin|swp|casp?|ldapr)[a-z]*$"
)


def baseline_violations(disassembly: str, machine: str) -> list[str]:
	"""Instruction lines a baseline CPU cannot run.

	`disassembly` is `objdump -d --no-show-raw-insn` output (`addr:<TAB>insn`).
	"""
	found = []
	for line in disassembly.splitlines():
		_, sep, text = line.partition(":\t")
		text = text.strip()
		if not sep or not text:
			continue
		mnemonic = text.split()[0]
		if machine == "x86_64":
			bad = (
				_X86_WIDE.search(text)
				or (mnemonic.startswith("v") and _X86_XMM.search(text))
				or mnemonic in _X86_BMI
			)
		else:
			bad = _A64.match(mnemonic)
		if bad:
			found.append(line.strip())
	return found


# --- the key -----------------------------------------------------------------


def plain(value: object) -> object:
	"""`value` as JSON can say it, a dataclass as its name and every one of its fields."""
	if is_dataclass(value) and not isinstance(value, type):
		return {"is": type(value).__name__, **{one.name: plain(getattr(value, one.name)) for one in fields(value)}}
	if isinstance(value, Mapping):
		return {name: plain(one) for name, one in value.items()}
	if isinstance(value, (list, tuple)):
		return [plain(one) for one in value]
	if value is None or isinstance(value, (str, int)):
		return value
	raise TypeError(f"a recipe cannot hold {value!r}")


def digest(value: object) -> str:
	"""20 hex digits of a value, the same on every machine and every Python."""
	return hashlib.sha256(json.dumps(plain(value), sort_keys=True).encode()).hexdigest()[:20]


def code_of(path: Path) -> str:
	"""A Python file's code: its text without comments, docstrings and blank lines.

	Text, and not a syntax tree or bytecode: those differ between Python
	versions, and a Mac, a container and a runner each have their own.
	"""
	text = path.read_text(encoding="utf-8")
	lines = text.splitlines()
	tree = ast.parse(text)
	documentation = {
		id(node.value)
		for node in ast.walk(tree)
		if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)
	}
	dropped: set[int] = set()
	# Lines of a string the program uses: a blank one there is part of it.
	quoted: set[int] = set()
	for node in ast.walk(tree):
		if not isinstance(node, (ast.Constant, ast.JoinedStr)):
			continue
		first, last = node.lineno, node.end_lineno or node.lineno
		# A docstring with code on its lines (`def f(): "..."`) stays, code and all.
		before = lines[first - 1].encode()[: node.col_offset].strip()
		after = lines[last - 1].encode()[node.end_col_offset or 0 :].strip()
		if id(node) in documentation and not before and not after:
			dropped.update(range(first, last + 1))
		elif last > first:
			quoted.update(range(first, last + 1))
	for token in tokenize.generate_tokens(io.StringIO(text).readline):
		if token.type == tokenize.COMMENT:
			row, column = token.start
			lines[row - 1] = lines[row - 1][:column].rstrip()
	return "\n".join(
		line
		for number, line in enumerate(lines, start=1)
		if number not in dropped and (line.strip() or number in quoted)
	)


def key(recipe: Recipe, root: Optional[str]) -> str:
	"""The name of what `perform` makes of `recipe`: see the top of this file.

	`root` is the text of what the recipe is performed in, for a target that has one.
	"""
	return digest([recipe, code_of(Path(__file__)), root])
