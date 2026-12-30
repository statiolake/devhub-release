#!/usr/bin/env python3
"""Less in the key than is run is the dangerous half: a stale build handed on as a
new one.
"""

from __future__ import annotations

import ast
import contextlib
import dataclasses
import hashlib
import io
import json
import os
import re
import shutil
import tarfile
import tempfile
import unittest
import warnings
from pathlib import Path
from unittest import mock

import build_bash
import build_openssh
import build_recipe
import build_tmux
from build_recipe import (
	PLACES,
	Answers,
	BuildFailed,
	Configure,
	Entry,
	Machine,
	OldestMacos,
	Recipe,
	Replace,
	Run,
	Unpack,
	check_tarball,
	code_of,
	digest,
	key,
	perform,
	plain,
	safe_extractall,
)
from build_tools import TARGETS
from product_metadata import DARWIN_MINIMUM_VERSION

SCRIPTS = Path(__file__).resolve().parent
RECIPES = {
	f"{module.__name__} {target}": module.recipe(target)
	for module in (build_tmux, build_bash, build_openssh)
	for target in TARGETS
}


def told(recipe: Recipe, **says: str) -> build_recipe.Build:
	"""A build of `recipe` on a machine whose programs answer what `says` has under their names."""

	class Told(build_recipe.Build):
		def ask(self, *argv: str) -> str:
			return says[argv[0]]

		def compiler_says(self, source: str) -> str:
			return says["cc"]

	machine = Machine(
		work=Path("/w"), downloads=Path("/d"), out=Path("/o"), variables={}, jobs=1, answers=None,
		log=io.StringIO(), step=lambda package, phase: contextlib.nullcontext(),
	)
	return Told(recipe, machine)


def imported(path: Path) -> set[str]:
	names: set[str] = set()
	for node in ast.walk(ast.parse(path.read_text())):
		if isinstance(node, ast.Import):
			names.update(alias.name for alias in node.names)
		elif isinstance(node, ast.ImportFrom):
			names.add(node.module or "")
	return names


class WhatIsRunIsInTheKey(unittest.TestCase):
	def test_the_key_is_of_the_whole_recipe_the_performer_and_what_it_is_performed_in(self) -> None:
		recipe = RECIPES["build_tmux linux-x64"]
		self.assertEqual(key(recipe, "FROM x"), digest([recipe, code_of(SCRIPTS / "build_recipe.py"), "FROM x"]))
		self.assertEqual(len({key(recipe, None), key(recipe, "FROM x"), key(recipe, "FROM y")}), 3)

	def test_every_field_of_a_recipe_moves_its_key(self) -> None:
		def changed(value: object) -> list[object]:
			if dataclasses.is_dataclass(value) and not isinstance(value, type):
				return [
					dataclasses.replace(value, **{field.name: other})
					for field in dataclasses.fields(value)
					for other in changed(getattr(value, field.name))
				]
			if isinstance(value, dict):
				return [{**value, "another": "x"}] + [
					{**value, name: other} for name, one in value.items() for other in changed(one)
				]
			if isinstance(value, tuple):
				return [(*value, "another")] + [
					(*value[:at], other, *value[at + 1 :]) for at, one in enumerate(value) for other in changed(one)
				]
			if isinstance(value, str):
				return [f"{value}x"]
			if isinstance(value, int):
				return [value + 1]
			if value is None:
				return ["x"]
			raise AssertionError(f"what is a changed {value!r}?")

		for name, recipe in RECIPES.items():
			with self.subTest(recipe=name):
				others = changed(recipe)
				self.assertGreater(len(others), 100)
				keys = {digest(other) for other in others}
				self.assertNotIn(digest(recipe), keys)
				self.assertEqual(len(keys), len(others))

	def test_a_recipe_holds_only_what_the_key_can_say(self) -> None:
		with self.assertRaises(TypeError):
			digest({"a": print})
		with self.assertRaises(TypeError):
			digest([Path("/a")])

	def test_only_the_performer_acts(self) -> None:
		# So what is run is what `perform` reads in its recipe. Of product_metadata,
		# which could start a program, a build script takes one word of product.json.
		for module in (build_tmux, build_bash, build_openssh):
			with self.subTest(module=module.__name__):
				self.assertLessEqual(
					imported(SCRIPTS / f"{module.__name__}.py"),
					{"__future__", "re", "sys", "dataclasses", "pathlib", "build_recipe", "build_sources", "build_tmux", "product_metadata"},
				)
				taken = [
					name.name
					for node in ast.walk(ast.parse((SCRIPTS / f"{module.__name__}.py").read_text()))
					if isinstance(node, ast.ImportFrom) and node.module == "product_metadata"
					for name in node.names
				]
				self.assertLessEqual(set(taken), {"DARWIN_MINIMUM_VERSION"})
				self.assertNotIn("import product_metadata", (SCRIPTS / f"{module.__name__}.py").read_text())

	def test_the_performer_is_all_in_its_own_file_and_asks_the_environment_nothing(self) -> None:
		# The key has this file's code, so nothing it does may be in another of
		# DevHub's; and a variable of the machine reaches it by `Machine` alone.
		names = imported(SCRIPTS / "build_recipe.py")
		self.assertEqual([name for name in names if (SCRIPTS / f"{name}.py").exists()], [])
		self.assertNotIn("os", names)
		self.assertNotIn("importlib", names)

	def test_the_code_of_the_performer_moves_every_key(self) -> None:
		with tempfile.TemporaryDirectory() as directory:
			copy = Path(directory) / "build_recipe.py"
			text = (SCRIPTS / "build_recipe.py").read_text()
			copy.write_text(text)
			self.assertEqual(code_of(copy), code_of(SCRIPTS / "build_recipe.py"))
			copy.write_text(text.replace('"w:gz"', '"w:xz"'))
			self.assertNotEqual(code_of(copy), code_of(SCRIPTS / "build_recipe.py"))


class NothingElseIsInTheKey(unittest.TestCase):
	def code(self, text: str) -> str:
		with tempfile.TemporaryDirectory() as directory:
			path = Path(directory) / "a.py"
			path.write_text(text)
			return code_of(path)

	def test_a_comment_a_docstring_and_a_blank_line_are_not(self) -> None:
		bare = 'import re\nX = "#no"\ndef f(a):\n\treturn f"{a} # no"\nclass C:\n\ty = 1\n'
		said = (
			'#!/usr/bin/env python3\n"""What it is.\n\nMore of it.\n"""\nimport re  # noqa\n\n# Why.\nX = "#no"  # a # b\n\n\n'
			'def f(a):\n\t"""One\n\n\tof these."""\n\n\t# Why.\n\treturn f"{a} # no"\n\n\nclass C:\n\t"""Ünïcode."""\n\n\ty = 1\n\t"""And its field."""\n'
		)
		self.assertEqual(self.code(said), self.code(bare))
		self.assertEqual(self.code(bare), bare.rstrip("\n"))

	def test_what_the_program_does_is(self) -> None:
		self.assertNotEqual(self.code("X = 1\n"), self.code("X = 2\n"))
		self.assertNotEqual(self.code('X = """a\n\nb"""\n'), self.code('X = """a\nb"""\n'))
		self.assertNotEqual(self.code('X = f"""a{1}\n\nb"""\n'), self.code('X = f"""a{1}\nb"""\n'))
		self.assertNotEqual(self.code('X = "a"  # b\n'), self.code('X = "a # b"\n'))
		self.assertNotEqual(self.code('def f(a=1): "x"\n'), self.code('def f(a=2): "x"\n'))

	def test_where_a_file_is_downloaded_from_is_not(self) -> None:
		stated = json.dumps(plain(build_bash.recipe("linux-x64")))
		self.assertIn(build_bash.BASH.sha256, stated)
		self.assertNotIn("ftp.gnu.org", stated)

	def test_this_machine_is_not(self) -> None:
		for name, recipe in RECIPES.items():
			with self.subTest(recipe=name):
				stated = json.dumps(plain(recipe))
				for own in (str(SCRIPTS), str(Path.home()), shutil.which("musl-gcc") or "/usr/bin/musl-gcc"):
					self.assertNotIn(own, stated)


class Recipes(unittest.TestCase):
	def test_every_place_and_every_file_a_recipe_names_is_one_it_has(self) -> None:
		for name, recipe in RECIPES.items():
			with self.subTest(recipe=name):
				stated = json.dumps(plain([recipe.environment, recipe.steps, recipe.contents, recipe.checks]))
				self.assertLessEqual(set(re.findall(r"\{(\w+)\}", stated)), {*PLACES, "jobs"})
				self.assertEqual(set(re.findall(r"\{files\}/([^\"]+)", stated)), set(recipe.files))
				unpacked = {step.archive for step in recipe.steps if isinstance(step, Unpack)}
				self.assertEqual(set(re.findall(r"\{pinned\}/([^\"]+)", stated)) | unpacked, set(recipe.pins))

	def test_every_file_a_build_downloads_is_pinned(self) -> None:
		for module in (build_tmux, build_bash, build_openssh):
			with self.subTest(module=module.__name__):
				self.assertEqual(
					{source.archive: source.sha256 for source in module.DOWNLOADS}, module.recipe("linux-x64").pins
				)

	def test_every_download_is_named_and_held_to_a_digest(self) -> None:
		for module in (build_tmux, build_bash, build_openssh):
			for pinned in module.DOWNLOADS:
				with self.subTest(archive=pinned.archive):
					self.assertRegex(pinned.sha256, r"^[0-9a-f]{64}$")
					self.assertTrue(pinned.url.startswith("https://"), pinned.url)
					self.assertTrue(pinned.url.endswith(f"/{pinned.archive}"), pinned.url)

	def test_every_source_is_the_version_it_says(self) -> None:
		# A pin that says 3.7c beside a URL that fetches 3.6 is a build nobody
		# reads twice, and the tarball would be named after the version that
		# was not built.
		for module in (build_tmux, build_bash, build_openssh):
			for source in module.SOURCES:
				with self.subTest(source=source.name):
					self.assertIn(source.version, source.url)
					self.assertEqual(source.unpacked, f"{source.name}-{source.version}")

	def test_names(self) -> None:
		recipe = build_bash.recipe("linux-arm64")
		self.assertEqual(recipe.top, "devhub-bash-linux-arm64")
		self.assertEqual(recipe.tarball, f"devhub-bash-linux-arm64-{build_bash.VERSION}.tar.gz")

	def test_a_linux_host_tool_is_static_and_for_the_oldest_cpu(self) -> None:
		for module in (build_tmux, build_bash):
			for target, march in (("linux-x64", "-march=x86-64 "), ("linux-arm64", "-march=armv8-a ")):
				with self.subTest(module=module.__name__, target=target):
					recipe = module.recipe(target)
					self.assertEqual(recipe.environment["CC"], "musl-gcc")
					self.assertIn(march, recipe.environment["CFLAGS"])
					kinds = {type(check).__name__ for check in recipe.checks}
					self.assertEqual(kinds, {"Static", "Baseline", "Answers"})

	def test_a_mac_build_is_for_the_oldest_macos_and_loads_the_os_alone(self) -> None:
		for module in (build_tmux, build_bash, build_openssh):
			with self.subTest(module=module.__name__):
				recipe = module.recipe("darwin-arm64")
				self.assertEqual(recipe.environment["MACOSX_DEPLOYMENT_TARGET"], DARWIN_MINIMUM_VERSION)
				self.assertEqual({type(check).__name__ for check in recipe.checks}, {"SystemOnly", "OldestMacos", "Answers"})
				programs = {f"{{stage}}/{name}" for name, entry in recipe.contents.items() if entry.mode == 0o755}
				self.assertEqual({check.file for check in recipe.checks if type(check) is OldestMacos}, programs)

	def test_debug_information_names_no_directory_of_the_build(self) -> None:
		for name, recipe in RECIPES.items():
			with self.subTest(recipe=name):
				flags = recipe.environment["CFLAGS"].split()
				if recipe.target.startswith("darwin"):
					self.assertNotIn("-g", flags)
				else:
					self.assertIn("-ffile-prefix-map={src}=src", flags)
					self.assertIn("-ffile-prefix-map={prefix}=prefix", flags)

	def test_the_machine_libraries_are_hidden_from_every_configure(self) -> None:
		for name, recipe in RECIPES.items():
			with self.subTest(recipe=name):
				self.assertEqual(recipe.environment["PKG_CONFIG_LIBDIR"], "{prefix}/lib/pkgconfig")


# A tool small enough to build in a test: autoconf's cache file and all.
CONFIGURE = """#!/bin/sh
# Generated by GNU Autoconf 2.72.
for a; do case $a in --cache-file=*) f=${a#--cache-file=};; esac; done
if [ -s "$f" ]; then echo reused >> "$RUNS"; else echo asked >> "$RUNS"; fi
env > seen
ls "$PREFIX" > prefix
[ -z "$f" ] || echo ac_cv_x=yes > "$f"
"""


class Performed(unittest.TestCase):
	def setUp(self) -> None:
		self.work = Path(tempfile.mkdtemp(prefix="recipe-test-"))
		self.addCleanup(lambda: shutil.rmtree(self.work, ignore_errors=True))
		self.runs = self.work / "runs"
		self.steps: list[tuple[str, str]] = []
		(self.work / "downloads").mkdir()
		self.archive({"configure": CONFIGURE, "LICENCE": "free\n"})

	def archive(self, contents: dict[str, str]) -> None:
		with tarfile.open(self.work / "downloads" / "hello-1.tar.gz", "w:gz") as tar:
			for name, text in contents.items():
				info = tarfile.TarInfo(f"hello-1/{name}")
				info.size, info.mode = len(text), 0o755
				tar.addfile(info, io.BytesIO(text.encode()))

	def recipe(self, **more: object) -> Recipe:
		tree = "{src}/hello-1"
		stated = dict(
			tool="hello",
			target="linux-x64",
			version="1",
			pins={
				"hello-1.tar.gz": hashlib.sha256((self.work / "downloads" / "hello-1.tar.gz").read_bytes()).hexdigest()
			},
			files={"program": "#!/bin/sh\necho hello OLD\n"},
			environment={"CC": "cc", "RUNS": str(self.runs), "PREFIX": "{prefix}"},
			steps=(
				Unpack("hello 1", "hello-1.tar.gz"),
				Configure("hello 1", ("./configure",), tree),
				Run("hello 1", "compile", ("cp", "{files}/program", "program"), tree),
				Replace("hello 1", f"{tree}/program", "OLD", "1"),
				Run("hello 1", "install", ("touch", "{prefix}/installed")),
				Run("hello 1", "compile", ("sh", "-c", "echo $ONCE"), environment={"ONCE": "said"}, stdout="{src}/db/entry"),
			),
			contents={
				"bin/hello": Entry(f"{tree}/program", 0o755),
				"licenses/hello.txt": Entry(f"{tree}/LICENCE", 0o644),
				"db": Entry("{src}/db"),
			},
			checks=(Answers(("/bin/sh", "{stage}/bin/hello"), stdout="hello 1", stderr=""),),
		)
		return Recipe(**{**stated, **more})  # type: ignore[arg-type]

	def machine(self, **more: object) -> Machine:
		@contextlib.contextmanager
		def step(package: str, phase: str):
			self.steps.append((package, phase))
			yield

		stated = dict(
			work=self.work,
			downloads=self.work / "downloads",
			out=self.work / "out",
			variables={"PATH": os.environ["PATH"], "HOME": "/home/user", "CFLAGS": "-O0", "TERMINFO": "/somewhere"},
			jobs=3,
			answers=self.work / "answers",
			log=(self.work / "log").open("a"),
			step=step,
		)
		return Machine(**{**stated, **more})  # type: ignore[arg-type]

	def perform(self, recipe: Recipe, **more: object) -> Path:
		machine = self.machine(**more)
		with machine.log:
			return perform(recipe, machine)

	def seen(self) -> dict[str, str]:
		lines = (self.work / "src" / "hello-1" / "seen").read_text().splitlines()
		return dict(line.split("=", 1) for line in lines if "=" in line)

	def test_makes_the_tarball_the_recipe_says(self) -> None:
		tarball = self.perform(self.recipe())
		self.assertEqual(tarball, self.work / "out" / "devhub-hello-linux-x64-1.tar.gz")
		with tarfile.open(tarball) as tar:
			files = {member.name: member.mode for member in tar.getmembers() if member.isfile()}
			said = tar.extractfile("devhub-hello-linux-x64/db/entry")
			assert said is not None
			self.assertEqual(said.read(), b"said\n")
		self.assertEqual(files.pop("devhub-hello-linux-x64/db/entry") & 0o400, 0o400)
		self.assertEqual(
			files, {"devhub-hello-linux-x64/bin/hello": 0o755, "devhub-hello-linux-x64/licenses/hello.txt": 0o644}
		)
		self.assertEqual(
			[phase for _, phase in self.steps],
			["prepare", "unpack", "configure", "compile", "patch", "install", "compile", "check", "pack"],
		)

	def test_a_command_is_given_the_recipes_environment_and_the_named_variables_only(self) -> None:
		os.environ["DEVHUB_RECIPE_TEST"] = "leaked"
		self.addCleanup(lambda: os.environ.pop("DEVHUB_RECIPE_TEST"))
		self.perform(self.recipe())
		# What a shell sets for itself.
		seen = {name: value for name, value in self.seen().items() if name not in ("PWD", "OLDPWD", "SHLVL", "_")}
		self.assertEqual(
			seen,
			{
				"PATH": os.environ["PATH"],
				"HOME": "/home/user",
				"CC": "cc",
				"RUNS": str(self.runs),
				"PREFIX": str(self.work / "prefix"),
			},
		)

	def test_nothing_of_an_earlier_build_is_there(self) -> None:
		# A changed option once left the objects of the build before it in place
		# (OpenSSH was unpacked over its old tree), and shipped them.
		self.perform(self.recipe())
		(self.work / "src" / "hello-1" / "stale.o").write_text("old")
		self.assertTrue((self.work / "prefix" / "installed").is_file())
		self.perform(self.recipe())
		self.assertFalse((self.work / "src" / "hello-1" / "stale.o").exists())
		self.assertEqual((self.work / "src" / "hello-1" / "prefix").read_text(), "")

	def test_a_download_that_is_not_the_pinned_one_is_never_unpacked(self) -> None:
		recipe = self.recipe()
		self.archive({"configure": "#!/bin/sh\necho owned\n"})
		with self.assertRaisesRegex(BuildFailed, "is not the hello-1.tar.gz pinned as"):
			self.perform(recipe)
		self.assertFalse((self.work / "src" / "hello-1").exists())

	def test_a_file_the_recipe_does_not_pin_is_not_there(self) -> None:
		(self.work / "downloads" / "extra.patch").write_text("extra")
		steps = (Run("hello 1", "patch", ("cat", "{pinned}/extra.patch")),)
		with self.assertRaisesRegex(BuildFailed, "extra.patch"):
			self.perform(self.recipe(steps=steps))

	def test_a_failure_names_the_command(self) -> None:
		with self.assertRaisesRegex(BuildFailed, r"`false now` in \{src\} ended with 1"):
			self.perform(self.recipe(steps=(Run("hello 1", "compile", ("false", "now")),)))
		with self.assertRaisesRegex(BuildFailed, "holds 'NEVER' 0 times, not once"):
			steps = (*self.recipe().steps, Replace("hello 1", "{src}/hello-1/program", "NEVER", ""))
			self.perform(self.recipe(steps=steps))
		with self.assertRaisesRegex(BuildFailed, "says 'hello 1' on stdout"):
			self.perform(self.recipe(checks=(Answers(("/bin/sh", "{stage}/bin/hello"), stdout="hello 2"),)))
		with self.assertRaisesRegex(BuildFailed, r"the build made no \{src\}/nothing"):
			self.perform(self.recipe(contents={"bin/hello": Entry("{src}/nothing", 0o755)}))

	def test_a_file_that_names_a_directory_of_this_machine_is_never_packed(self) -> None:
		def holding(text: str, file: str) -> Recipe:
			put = Run("hello 1", "compile", ("sh", "-c", f"printf '\\0%s\\0' \"{text}\" >> {file}"))
			return self.recipe(steps=(*self.recipe().steps, put), checks=())

		for text, file, named in (
			("{prefix}/etc/ssl", "{src}/hello-1/program", "bin/hello: {work}/prefix/etc/ssl"),
			("{src}/a.c", "{src}/db/entry", "db/entry: {work}/src/a.c"),
			("$HOME/x", "{src}/hello-1/LICENCE", "licenses/hello.txt: /home/user/x"),
		):
			with self.subTest(file=file):
				with self.assertRaisesRegex(BuildFailed, re.escape(named.format(work=self.work))):
					self.perform(holding(text, file))
				self.assertFalse((self.work / "out").exists())

		# A home that is a link is named by where it leads too.
		(self.work / "real").mkdir()
		(self.work / "home").symlink_to(self.work / "real")
		linked = {"PATH": os.environ["PATH"], "HOME": str(self.work / "home")}
		self.addCleanup(shutil.rmtree, self.work.with_name(f"{self.work.name}-build"), ignore_errors=True)
		with self.assertRaisesRegex(BuildFailed, re.escape(f"bin/hello: {(self.work / 'real').resolve()}/x")):
			self.perform(
				holding(f"{self.work.resolve()}/real/x", "{src}/hello-1/program"),
				variables=linked,
				work=self.work.with_name(f"{self.work.name}-build"),
			)

		# Another's directory that begins like this one's, and a system's.
		self.perform(holding("/home/username /etc/ssl /tmp/x", "{src}/hello-1/program"))
		# A home that is the root directory is in every path and says nothing.
		at_root = {"PATH": os.environ["PATH"], "HOME": "/"}
		self.perform(holding("/etc/ssl", "{src}/hello-1/program"), variables=at_root)

	def test_the_tarball_does_not_say_who_packed_it(self) -> None:
		with tarfile.open(self.perform(self.recipe())) as tar:
			owners = {(member.uid, member.gid, member.uname, member.gname) for member in tar.getmembers()}
		self.assertEqual(owners, {(0, 0, "", "")})

	def asked(self) -> list[str]:
		return self.runs.read_text().split()

	def test_configures_answers_are_kept_while_asking_again_would_give_the_same(self) -> None:
		self.perform(self.recipe())
		self.perform(self.recipe())
		self.perform(self.recipe(), variables={"PATH": os.environ["PATH"], "HOME": "/another", "TMPDIR": "/tmp"})
		self.assertEqual(self.asked(), ["asked", "reused", "reused"])

		self.perform(self.recipe(environment={**self.recipe().environment, "CFLAGS": "-O0"}))
		self.perform(self.recipe(), variables={"PATH": f"{os.environ['PATH']}:/another", "HOME": "/home/user"})
		# A library built before it another way (LibreSSL, for OpenSSH).
		before = Run("library 1", "install", ("true", "--without-something"))
		self.perform(self.recipe(steps=(before, *self.recipe().steps)))
		self.assertEqual(self.asked()[3:], ["asked", "asked", "asked"])
		# What comes after a configure decides none of its answers.
		self.perform(self.recipe(steps=(*self.recipe().steps, before)))
		self.assertEqual(self.asked()[6:], ["reused"])

		self.perform(self.recipe(), answers=None)
		self.assertEqual(self.asked()[7:], ["asked"])

	def test_a_configure_that_fails_on_kept_answers_is_asked_again(self) -> None:
		self.archive({"configure": CONFIGURE + '[ "$(tail -n 1 "$RUNS")" = asked ]\n', "LICENCE": "free\n"})
		self.perform(self.recipe())
		self.perform(self.recipe())
		self.assertEqual(self.asked(), ["asked", "reused", "asked"])

	def test_a_mac_configure_is_told_that_what_the_oldest_macos_lacks_is_missing(self) -> None:
		# The names as autoconf 2.72, bash's own test and ncurses' autoconf write them.
		script = CONFIGURE + (
			"env | grep _cv_func_ | sort > told\n"
			"unused() {\n"
			'ac_fn_c_check_func "$LINENO" "pipe2" "ac_cv_func_pipe2"\n'
			"if test ${bash_cv_func_strchrnul_works+y}; then :; fi\n"
			"for ac_func in \\\nold_one newest \\\n\ndo :; done\n"
			"echo $x_cv_func_pipe2_broken $ac_cv_func_old_one\n}\n"
		)
		self.archive({"configure": script, "LICENCE": "free\n"})
		tools = self.work / "tools"
		tools.mkdir()
		compiler = tools / "cc"
		linux = self.recipe()
		mac = self.recipe(environment={**linux.environment, "MACOSX_DEPLOYMENT_TARGET": "13.0"})
		variables = {"PATH": f"{tools}:{os.environ['PATH']}", "HOME": "/home/user"}
		told_file = self.work / "src" / "hello-1" / "told"

		def answers(*newer: str) -> None:
			"""A compiler that says those are newer, when it is asked of them."""
			compiler.write_text(
				'#!/bin/sh\n[ "$1" = --version ] && exit\nasked=$(cat)\n'
				f"for name in {build_recipe.NEWER} {' '.join(newer)}; do case $asked in *\"&$name;\"*)\n"
				"echo \"<stdin>:9:1: warning: '$name' is only available on macOS 15.4 or newer "
				'[-Wunguarded-availability-new]" >&2;; esac; done\nexit 1\n'
			)
			compiler.chmod(0o755)

		answers()
		self.perform(mac, variables=variables)
		self.assertEqual(told_file.read_text(), "")
		# The answers kept from before say the functions are there: they are not taken.
		answers("strchrnul", "pipe2", "newest", "never_asked")
		self.perform(mac, variables=variables)
		self.assertEqual(
			told_file.read_text().split(),
			[
				"ac_cv_func_newest=no", "ac_cv_func_pipe2=no", "ac_cv_func_strchrnul=no",
				"bash_cv_func_strchrnul_works=no",
			],
		)
		self.perform(mac, variables=variables)
		self.assertEqual(self.asked(), ["asked", "asked", "reused"])
		self.assertIn("strchrnul is of macOS 15.4: configure is told it is missing", (self.work / "log").read_text())
		self.perform(mac, variables=variables, answers=None)
		self.assertIn("ac_cv_func_pipe2=no", told_file.read_text())
		# Linux has no oldest macOS.
		self.perform(linux, variables=variables)
		self.assertEqual(told_file.read_text(), "")

		compiler.write_text("#!/bin/sh\necho gcc says nothing >&2\n")
		with self.assertRaisesRegex(BuildFailed, "(?s)must be Apple's clang.*gcc says nothing"):
			self.perform(mac, variables=variables)

	def test_a_configure_that_is_not_autoconfs_is_run_as_it_is(self) -> None:
		self.archive({"configure": "#!/bin/sh\n[ $# -eq 0 ]\n", "LICENCE": "free\n"})
		self.perform(self.recipe())
		self.assertFalse((self.work / "answers").exists())


class Extracting(unittest.TestCase):
	"""By the python a Mac build finds, whose tarfile has no `data_filter`."""

	def setUp(self) -> None:
		self.work = Path(tempfile.mkdtemp(prefix="extract-test-"))
		self.addCleanup(shutil.rmtree, self.work)

	def extract(self, *members: tarfile.TarInfo) -> None:
		packed = io.BytesIO()
		with tarfile.open(fileobj=packed, mode="w") as tar:
			for member in members:
				tar.addfile(member, io.BytesIO(b"x" * member.size))
		packed.seek(0)
		shutil.rmtree(self.work / "into", ignore_errors=True)
		(self.work / "into").mkdir()
		with (
			mock.patch.object(build_recipe, "hasattr", lambda *_: False, create=True),
			tarfile.open(fileobj=packed) as tar,
			warnings.catch_warnings(),
		):
			warnings.simplefilter("ignore", DeprecationWarning)
			safe_extractall(tar, self.work / "into")

	def member(self, name: str, kind: bytes = tarfile.REGTYPE, link: str = "") -> tarfile.TarInfo:
		info = tarfile.TarInfo(name)
		info.type, info.linkname, info.size = kind, link, 1 if kind == tarfile.REGTYPE else 0
		return info

	def test_what_stays_in_the_tree_is_extracted(self) -> None:
		self.extract(
			self.member("a/file"),
			self.member("a/link", tarfile.SYMTYPE, "../a/file"),
			self.member("b/hard", tarfile.LNKTYPE, "a/file"),
		)
		self.assertEqual((self.work / "into/a/link").read_text(), "x")
		self.assertEqual((self.work / "into/b/hard").read_text(), "x")

	def test_what_would_land_outside_it_is_refused_with_nothing_extracted(self) -> None:
		for bad, why in (
			(self.member("../out"), "member escapes"),
			(self.member(f"{self.work}/out"), "member escapes"),
			(self.member("a/pipe", tarfile.FIFOTYPE), "device or fifo"),
			(self.member("a/null", tarfile.CHRTYPE), "device or fifo"),
			(self.member("a/link", tarfile.SYMTYPE, "../../out"), "link escapes"),
			(self.member("a/link", tarfile.SYMTYPE, "/etc"), "link escapes"),
			(self.member("a/hard", tarfile.LNKTYPE, "../out"), "link escapes"),
		):
			with self.subTest(name=bad.name, link=bad.linkname):
				with self.assertRaisesRegex(BuildFailed, why):
					self.extract(self.member("first"), bad)
				self.assertEqual(list((self.work / "into").iterdir()), [])


class ReadBack(unittest.TestCase):

	def setUp(self) -> None:
		self.work = Path(tempfile.mkdtemp(prefix="recipe-test-"))
		self.addCleanup(lambda: shutil.rmtree(self.work, ignore_errors=True))

	def packed(self, recipe: Recipe, without: str = "", mode: int | None = None, stray: str = "") -> Path:
		tarball = self.work / recipe.tarball
		with tarfile.open(tarball, "w:gz") as tar:
			for name, entry in recipe.contents.items():
				if name == without:
					continue
				info = tarfile.TarInfo(f"{recipe.top}/{name}" + ("/x" if entry.mode is None else ""))
				info.mode = entry.mode or 0o644
				if mode is not None and info.mode == 0o755:
					info.mode = mode
				tar.addfile(info, io.BytesIO(b""))
			if stray:
				tar.addfile(tarfile.TarInfo(stray), io.BytesIO(b""))
		return tarball

	def test_accepts_what_each_recipe_packs_and_refuses_it_without_any_part(self) -> None:
		for name, recipe in RECIPES.items():
			with self.subTest(recipe=name):
				check_tarball(self.packed(recipe), recipe)
				for missing in recipe.contents:
					with self.assertRaisesRegex(BuildFailed, re.escape(missing)):
						check_tarball(self.packed(recipe, without=missing), recipe)
				with self.assertRaisesRegex(BuildFailed, "is mode 644, not 755"):
					check_tarball(self.packed(recipe, mode=0o644), recipe)
				with self.assertRaisesRegex(BuildFailed, "exactly one directory"):
					check_tarball(self.packed(recipe, stray="stray/README"), recipe)

	def test_what_each_tool_carries(self) -> None:
		self.assertEqual(
			set(build_tmux.recipe("linux-x64").contents),
			{"bin/tmux", "terminfo", "licenses/tmux.txt", "licenses/libevent.txt", "licenses/ncurses.txt"},
		)
		# GPL-3.0: the licence travels with the binary.
		self.assertEqual(set(build_bash.recipe("linux-x64").contents), {"bin/bash", "licenses/bash.txt"})
		self.assertEqual(
			set(build_openssh.recipe("darwin-arm64").contents),
			{
				"bin/ssh", "libexec/ssh-pkcs11-helper",
				"licenses/openssh.txt", "licenses/libressl.txt", "licenses/zlib.txt",
			},
		)


class Checks(unittest.TestCase):
	"""What a build refuses to hand on, by what the machine's programs say of it."""

	def test_a_linux_host_tool_that_is_not_static(self) -> None:
		recipe = RECIPES["build_tmux linux-x64"]
		check = recipe.checks[0]
		check.perform(told(recipe, file="tmux: ELF 64-bit LSB executable, statically linked"))
		with self.assertRaisesRegex(BuildFailed, "not statically linked"):
			check.perform(told(recipe, file="tmux: ELF 64-bit LSB pie executable, dynamically linked"))

	def test_a_mac_tool_that_loads_a_homebrew_library(self) -> None:
		recipe = RECIPES["build_tmux darwin-arm64"]
		check = recipe.checks[0]
		ours = "tmux:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)\n"
		check.perform(told(recipe, otool=ours))
		with self.assertRaisesRegex(BuildFailed, "libevent"):
			check.perform(told(recipe, otool=f"{ours}\t/opt/homebrew/opt/libevent/lib/libevent-2.1.7.dylib (x)\n"))

	def test_a_mac_tool_that_imports_what_the_oldest_macos_lacks(self) -> None:
		recipe = RECIPES["build_bash darwin-arm64"]
		check = recipe.checks[1]

		def newer(**names: str) -> str:
			"""As clang says it, an error of a name it does not know between them."""
			names = {build_recipe.NEWER: "13.0.1", **names}
			return "<stdin>:3:47: error: use of undeclared identifier 'rl_line'\n".join(
				f"<stdin>:9:45: warning: '{name}' is only available on macOS {version} or newer "
				f"[-Wunguarded-availability-new]\n<stdin>:9:45: note: enclose '{name}' in a __builtin_available check "
				"to silence this warning\n"
				for name, version in names.items()
			)

		ours = (
			"                 (undefined) external _malloc (from libSystem)\n"
			"                 (undefined) external _realpath$DARWIN_EXTSN (from libSystem)\n"
			"                 (undefined [lazy bound]) external ___stack_chk_fail (from libSystem)\n"
		)
		self.assertEqual(
			build_recipe.macos_imports(ours), {"malloc": False, "realpath": False, "__stack_chk_fail": False}
		)
		weak = "                 (undefined) weak external _strchrnul (from libSystem)\n"
		check.perform(told(recipe, nm=ours, cc=newer()))
		with self.assertRaisesRegex(BuildFailed, r"macOS 13\.0 .*\n  strchrnul \(from macOS 15\.4, weak: null"):
			check.perform(told(recipe, nm=ours + weak, cc=newer(strchrnul="15.4")))
		# Of a header that is not asked, weak says enough.
		with self.assertRaisesRegex(BuildFailed, r"strchrnul \(the headers asked do not say from which macOS, weak"):
			check.perform(told(recipe, nm=ours + weak, cc=newer()))
		# Declared by the source itself.
		with self.assertRaisesRegex(BuildFailed, r"\n  pipe2 \(from macOS 27\.0\)\n"):
			check.perform(told(recipe, nm=f"{ours} (undefined) external _pipe2 (from libSystem)\n", cc=newer(pipe2="27.0")))
		with self.assertRaisesRegex(BuildFailed, "no import"):
			check.perform(told(recipe, nm="", cc=newer()))

	def test_an_instruction_beyond_the_baseline(self) -> None:
		recipe = RECIPES["build_bash linux-x64"]
		check = recipe.checks[1]
		check.perform(told(recipe, objdump="  1:\tmovdqu (%rax),%xmm0\n"))
		with self.assertRaisesRegex(BuildFailed, "SIGILL"):
			check.perform(told(recipe, objdump="  1:\tvmovdqu (%rax),%ymm0\n"))


class LibrariesOutsideMacos(unittest.TestCase):
	def test_accepts_only_what_macos_ships(self) -> None:
		output = (
			"build/bin/whisper-cli:\n"
			"\t/System/Library/Frameworks/Metal.framework/Versions/A/Metal (compatibility version 1.0.0)\n"
			"\t/usr/lib/libc++.1.dylib (compatibility version 1.0.0)\n"
			"\t/opt/homebrew/opt/libomp/lib/libomp.dylib (compatibility version 5.0.0)\n"
			"\t/System/Volumes/Data/opt/lib/libevent.dylib (compatibility version 5.0.0)\n"
			"\t@rpath/libggml.dylib (compatibility version 0.0.0)\n"
		)
		self.assertEqual(
			build_recipe.libraries_outside_macos(output),
			["/opt/homebrew/opt/libomp/lib/libomp.dylib", "/System/Volumes/Data/opt/lib/libevent.dylib", "@rpath/libggml.dylib"],
		)


if __name__ == "__main__":
	unittest.main()
