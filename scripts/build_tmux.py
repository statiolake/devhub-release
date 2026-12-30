#!/usr/bin/env python3
"""The build of the tmux DevHub runs, on a host and inside the app, as a recipe. Why it brings its
own, why the build is static and musl's, and why a terminfo database travels with it:
`docs/remote-ssh.md`, "tmux on the host".

An Alpine container would produce the same thing, and is the usual answer, but it needs a container
runtime on the runner and a second set of pins for the base image. `musl-gcc` is one apt package, is
present for both architectures, and makes the build the same three `./configure && make` runs
whether it runs in CI or on a developer's own Ubuntu.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_recipe import (  # noqa: E402
	Answers,
	Baseline,
	Configure,
	Entry,
	OldestMacos,
	Recipe,
	Replace,
	Run,
	Static,
	SystemOnly,
	Unpack,
)
from build_sources import Source, pins  # noqa: E402
from product_metadata import DARWIN_MINIMUM_VERSION  # noqa: E402

# tmux 3.7c is the newest release that is not a candidate (3.8-rc exists, marked
# prerelease): a candidate is not something to install on someone's NAS. The
# checksums are the ones GitHub publishes for the release assets and, for
# ncurses, the digest ftp.gnu.org and invisible-mirror.net both serve.
#
# Moving any of these three is a deliberate act: new pins here and in
# product.json.
TMUX = Source(
	name="tmux",
	version="3.7c",
	url="https://github.com/tmux/tmux/releases/download/3.7c/tmux-3.7c.tar.gz",
	sha256="7c60cae9a0e25288e2e24750aafc9e8800fc7fd4555e447e1b29ee4201cfb3bf",
	license_file="COPYING",
)

LIBEVENT = Source(
	name="libevent",
	version="2.1.13-stable",
	url=(
		"https://github.com/libevent/libevent/releases/download/"
		"release-2.1.13-stable/libevent-2.1.13-stable.tar.gz"
	),
	sha256="f7e9383b8c0baa81b687e5b5eecc01beefaf1b19b64151d95ed61647fe7a315c",
	license_file="LICENSE",
)

NCURSES = Source(
	name="ncurses",
	version="6.6",
	url="https://ftp.gnu.org/gnu/ncurses/ncurses-6.6.tar.gz",
	sha256="355b4cbbed880b0381a04c46617b7656e362585d52e9cf84a67e2009b749ff11",
	license_file="COPYING",
)

# In the order they are built: tmux links the other two.
SOURCES = (NCURSES, LIBEVENT, TMUX)
DOWNLOADS = SOURCES

# Fixes DevHub applies to the tmux release, in order, from `scripts/tmux-patches/`
# with `patch -p1` from the tree's root. Each is a commit from tmux's own
# master that no release has yet, named by its hash; each file says what it
# fixes. Drop one when TMUX moves to a release that has it (and the version
# below then loses its suffix with the last one).
#
#   608f3078: a control client that exits with output queued for it can make
#   the server exit with "fatal: not enough data", ending every session on it
#   — every terminal and every Agent DevHub runs on that machine.
#
#   ef52b9e1, 43d1445d: a line with wide characters (Japanese, emoji) fitted
#   to a new width is wrapped far short of the pane's edge, and falls into
#   several lines.
TMUX_PATCHES = (
	"608f3078-discard-blocks-of-an-ignored-pane.patch",
	"ef52b9e1-padding-cells-take-no-width.patch",
	"43d1445d-keep-a-line-wrapped-in-reflow.patch",
)
TMUX_PATCH_DIR = Path(__file__).resolve().parent / "tmux-patches"

# The release before the `+` is what decides whether a running server speaks
# DevHub's tmux (`terminal/tmuxServer.ts`, `ensureVersion`).
VERSION = f"{TMUX.version}+devhub.{len(TMUX_PATCHES)}" if TMUX_PATCHES else TMUX.version

# The terminfo entries the tarball carries. Two questions are being answered:
# what `TERM` DevHub sets on the client it attaches with, and what `TERM` tmux
# sets inside its own panes (`screen*` and `tmux*`, by tmux's `default-terminal`).
# The rest are there because a person will eventually run something in a pane
# that asks for one, and each costs about two kilobytes.
#
# A name missing from the pinned ncurses' database fails the build (`infocmp`
# finds no entry of it): mistyped here, or dropped upstream. Silently shipping a
# terminfo directory without `tmux-256color` in it would produce panes that
# render, mostly, and lose colour and cursor keys in ways nobody traces back
# here.
TERMINFO_ENTRIES = (
	"xterm",
	"xterm-color",
	"xterm-256color",
	"screen",
	"screen-256color",
	"tmux",
	"tmux-256color",
	"linux",
	"vt100",
	"ansi",
	"dumb",
)


# Stated for each architecture, never left to the toolchain's default:
# `docs/bundled-binaries.md`, "For the oldest CPU of each architecture".
BASELINE_CFLAGS = {
	"x64": "-O2 -g -march=x86-64 -mtune=generic",
	"arm64": "-O2 -g -march=armv8-a -mtune=generic",
}

SOURCE_PATHS = "-ffile-prefix-map={src}=src -ffile-prefix-map={prefix}=prefix"

MACHINES = {"x64": "x86_64", "arm64": "aarch64"}


def environment(target: str, linux_compiler: str = "musl-gcc") -> dict[str, str]:
	"""`PKG_CONFIG_PATH` and `PKG_CONFIG_LIBDIR` together are what stop a configure
	from finding the *machine's* libraries: the first adds the prefix, the
	second removes everywhere else. Without the second, a runner with
	`libevent-dev` installed produces a tmux linked against a libevent this
	build never checksummed.
	"""
	os_name, _, arch = target.partition("-")
	stated = {
		"CC": linux_compiler if os_name == "linux" else "cc",
		"PKG_CONFIG_PATH": "{prefix}/lib/pkgconfig",
		"PKG_CONFIG_LIBDIR": "{prefix}/lib/pkgconfig",
		"CPPFLAGS": "-I{prefix}/include",
		"LDFLAGS": "-L{prefix}/lib",
	}
	if os_name == "linux":
		stated["CFLAGS"] = f"{BASELINE_CFLAGS[arch]} {SOURCE_PATHS}"
	else:
		# Without `-g`, which a configure adds when it is given no flags.
		stated["CFLAGS"] = "-O2"
		stated["MACOSX_DEPLOYMENT_TARGET"] = DARWIN_MINIMUM_VERSION
	return stated


def library(source: Source, *flags: str, install: tuple[str, ...] = ("install",)) -> tuple:
	tree = f"{{src}}/{source.unpacked}"
	return (
		Configure(source.label, ("./configure", "--prefix={prefix}", *flags), tree),
		Run(source.label, "compile", ("make", "-j{jobs}"), tree),
		Run(source.label, "install", ("make", *install), tree),
	)


# `--enable-widec` because tmux wants `ncursesw`; `--without-shared` and
# `--with-normal` because only the archive is ever linked; `--enable-pc-files`
# because tmux's configure asks pkg-config for it and takes the answer.
NCURSES_FLAGS = (
	"--without-shared",
	"--with-normal",
	"--enable-widec",
	"--enable-pc-files",
	"--with-pkg-config-libdir={prefix}/lib/pkgconfig",
	# Where the binary looks for an entry: the conventional directories. DevHub
	# sets `TERMINFO` to the unpacked `terminfo/`, which wins over them; this is
	# only what a person running the binary by hand gets. The first is stated
	# and not left to configure's own choice, which is a directory of the build.
	"--with-default-terminfo-dir=/usr/share/terminfo",
	"--with-terminfo-dirs=/usr/share/terminfo:/lib/terminfo:/etc/terminfo",
	"--without-debug",
	"--without-ada",
	"--without-cxx-binding",
	"--without-manpages",
	"--without-tests",
)

# What is installed of ncurses: never its database (`install`, `install.data`).
# That one empties the default terminfo directory before it fills it, which is
# the directory of the machine that builds.
NCURSES_INSTALL = ("install.libs", "install.includes", "install.progs")

# The pinned ncurses' whole database; the entries the tarball ships are read out
# of it.
TERMINFO_DATABASE = "{prefix}/terminfo"

# libevent's core, without OpenSSL and without the shared library. tmux uses
# the event loop and nothing else; `--disable-openssl` keeps a further pinned
# dependency out of the picture entirely rather than linking one in that no
# code path reaches.
LIBEVENT_FLAGS = (
	"--disable-shared",
	"--enable-static",
	"--disable-openssl",
	"--disable-samples",
	"--disable-libevent-regress",
)


def patch_tmux(tree: str) -> tuple:
	"""`--fuzz=0`: the lines around a change are the release's, exactly, or the
	build stops there. A patch that found its place by fuzz in a source that
	has moved is a change nobody read.

	The version tmux prints (`-V`, `#{version}`) is configure's `VERSION`,
	compiled in as `TMUX_VERSION`; it is set there, once, so the binary states
	the fact the rest of DevHub checks rather than the release it started from.
	"""
	return (
		*(
			Run(
				TMUX.label,
				"patch",
				("patch", "-p1", "--forward", "--batch", "--fuzz=0", "-i", f"{{files}}/{name}"),
				tree,
			)
			for name in TMUX_PATCHES
		),
		Replace(
			TMUX.label,
			f"{tree}/configure",
			f"\n VERSION='{TMUX.version}'\n",
			f"\n VERSION='{VERSION}'\n",
		),
	)


def compile_terminfo(into: str) -> tuple:
	"""Write the entries the tarball ships, flattened, into a fresh database.

	`infocmp` prints an entry with every `use=` already resolved, so each file
	written here is complete on its own and the directory has no ordering to
	get wrong. `tic` then compiles them with the same ncurses that is linked
	into the binary that will read them.

	Both read the database compiled first, from the source ncurses' own `make`
	prepared and with the options its install gives `tic` (`TERMINFO`,
	`TERMINFO_DIRS`): the point is a database built from the pinned source, and
	a build machine's own `/usr/share/terminfo` shadowing one entry of it would
	be invisible here and wrong on the host.
	"""
	database = TERMINFO_DATABASE
	ours = {"TERMINFO": database, "TERMINFO_DIRS": database}
	source = f"{{src}}/{NCURSES.unpacked}/misc/terminfo.tmp"
	steps = [
		Run("terminfo", "compile", ("{prefix}/bin/tic", "-x", "-s", "-o", database, source), environment=ours),
	]
	for term in TERMINFO_ENTRIES:
		text = f"{{src}}/{term}.terminfo"
		steps += [
			Run(
				"terminfo",
				"compile",
				("{prefix}/bin/infocmp", "-A", database, "-x", term),
				environment=ours,
				stdout=text,
			),
			Run("terminfo", "compile", ("{prefix}/bin/tic", "-x", "-o", into, text), environment=ours),
		]
	return tuple(steps)


def recipe(target: str) -> Recipe:
	os_name, _, arch = target.partition("-")
	linux = os_name == "linux"
	tree = f"{{src}}/{TMUX.unpacked}"
	binary = "{stage}/bin/tmux"
	return Recipe(
		tool="tmux",
		target=target,
		version=VERSION,
		pins=pins(DOWNLOADS),
		files={name: (TMUX_PATCH_DIR / name).read_text(encoding="utf-8") for name in TMUX_PATCHES},
		environment=environment(target),
		steps=(
			*(Unpack(source.label, source.archive) for source in SOURCES),
			*patch_tmux(tree),
			*library(NCURSES, *NCURSES_FLAGS, install=NCURSES_INSTALL),
			*library(LIBEVENT, *LIBEVENT_FLAGS),
			Configure(
				TMUX.label,
				(
					"./configure",
					"--prefix={prefix}",
					# `--disable-jemalloc` is not optional in the sense of being
					# a preference: tmux's configure refuses to continue without
					# one of the two, and a jemalloc would be a fourth thing to
					# pin, check and link in for an allocator this build has no
					# reason to want. `--disable-utf8proc` for the same reason:
					# tmux's built-in width tables are what a terminal
					# multiplexer on a server needs, and the alternative is
					# another library.
					"--disable-utf8proc",
					"--disable-jemalloc",
					# tmux's own flag for `-static`, passed only where a static libc exists:
					# Apple ships no crt0.o.
					*(("--enable-static",) if linux else ()),
				),
				tree,
			),
			Run(TMUX.label, "compile", ("make", "-j{jobs}"), tree),
			*compile_terminfo("{src}/terminfo"),
		),
		contents={
			"bin/tmux": Entry(f"{tree}/tmux", 0o755),
			"terminfo": Entry("{src}/terminfo"),
			**licenses(SOURCES),
		},
		checks=(
			*linkage(binary, target),
			Answers((binary, "-V"), stdout=re.escape(f"tmux {VERSION}")),
		),
	)


def licenses(sources: tuple[Source, ...]) -> dict[str, Entry]:
	return {
		f"licenses/{source.name}.txt": Entry(f"{{src}}/{source.unpacked}/{source.license_file}", 0o644)
		for source in sources
	}


def linkage(binary: str, target: str) -> tuple:
	os_name, _, arch = target.partition("-")
	if os_name == "darwin":
		return (SystemOnly(binary), OldestMacos(binary))
	return (Static(binary), Baseline(binary, MACHINES[arch]))
