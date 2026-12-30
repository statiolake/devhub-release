#!/usr/bin/env python3
"""The build of the bash DevHub runs Claude Code in, on every host and inside the app,
as a recipe: `docs/remote-ssh.md`, "bash for Claude Code". It is static and musl's
for tmux's reasons ("Static, and why musl", there): bash calls `getpwuid` at startup
too.

Claude Code runs bash non-interactively, so nothing here needs a terminfo database.
"""

from __future__ import annotations

import re
import sys
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_recipe import Answers, Configure, Entry, Recipe, Run, Unpack  # noqa: E402
from build_sources import Pinned, Source, pins  # noqa: E402
from build_tmux import environment, licenses, linkage  # noqa: E402

# bash 5.3 is the newest release. Its digest and every patch's below are the
# ones Homebrew's formula pins for the same files from the same GNU mirrors;
# they were written here from that formula, not from a download of our own
# (ftp.gnu.org was out of reach where this was written), so the first build
# that fetches them is the check — and a mismatch stops it.
BASH = Source(
	name="bash",
	version="5.3",
	url="https://ftp.gnu.org/gnu/bash/bash-5.3.tar.gz",
	sha256="0d5cd86965f869a26cf64f4b71be7b96f90a3ba8b3d74e27e8e9d9d5550f31ba",
	license_file="COPYING",
)

SOURCES = (BASH,)


@dataclass(frozen=True)
class Patch:

	level: int
	sha256: str

	@property
	def archive(self) -> str:
		return f"bash{BASH.version.replace('.', '')}-{self.level:03d}"

	@property
	def url(self) -> str:
		return f"https://ftp.gnu.org/gnu/bash/bash-{BASH.version}-patches/{self.archive}"


# In order: each patch assumes the ones before it. Adding one is appending its
# digest here, which moves the version by one.
PATCHES = tuple(
	Patch(level, digest)
	for level, digest in enumerate(
		(
			"1f608434364af86b9b45c8b0ea3fb3b165fb830d27697e6cdfc7ac17dee3287f",
			"e385548a00130765ec7938a56fbdca52447ab41fabc95a25f19ade527e282001",
			"f245d9c7dc3f5a20d84b53d249334747940936f09dc97e1dcb89fc3ab37d60ed",
			"9591d245045529f32f0812f94180b9d9ce9023f5a765c039b852e5dfc99747d0",
			"cca1ef52dbbf433bc98e33269b64b2c814028efe2538be1e2c9a377da90bc99d",
			"29119addefed8eff91ae37fd51822c31780ee30d4a28376e96002706c995ff10",
			"c0976bbfffa1453c7cfdd62058f206a318568ff2d690f5d4fa048793fa3eb299",
			"097cd723cbfb8907674ac32214063a3fd85282657ec5b4e544d2c0f719653fb4",
			"eee30fe78a4b0cb2fe20e010e00308899cfc613e0774ebb3c8557a1552f24f8c",
			"cf76f1cce2ea300c18bff9f002d21f280cc931acd17c28518110b93fe6e72569",
			"0298df8f5ea2a31d3be43ed7d269c5b3c7c342dd5b570bea7f64d66dcbbe7531",
			"d71379b39bebaedaf123414414e77fb458a0a43b9ad3116594c6df7ca6754573",
			"042f9cda967e24bf4211944697441e93d06ff42b4b998629a98a1b249279f200",
			"bd4360b401d38507e358783dcad8536a99c6789f0d3a5bd0cfb8c4a34144696c",
			"55b79ceee2fc27f6767eed697e939a7eb2fe2a28c01556bd75f18d581014f46e",
			"9ea29b266b7d24cb34d0ff3f1c4631e4d527bfe2d1ef15d17cdb924bf31ef767",
			"443b927b45c1558ca72052410f8b8f6e5152b617ed707061a2781d4375b0d1c3",
			"ae715d76c50341d7d7095e9a8d2eeed1ca9546152c2ac7289206f90cf30ac697",
			"a25c581e4d0057dea3833918438a930e2e86ee4c6dc17fe15267b7f04cbc4e3d",
			"df217ed3a9122aa2286d9b67bbe348661b6a9db262b580c29150dae55d532896",
		),
		start=1,
	)
)

# What `bash --version` prints once every patch is applied.
VERSION = f"{BASH.version}.{len(PATCHES)}"

DOWNLOADS: tuple[Pinned, ...] = (*SOURCES, *PATCHES)


def bash_environment(target: str) -> dict[str, str]:
	"""`build_tmux.environment`, and bash's own termcap rather than the machine's: a
	runner with `libncurses-dev` installed must not produce a bash linked against
	a library this build never checksummed."""
	stated = environment(target)
	stated["bash_cv_termcap_lib"] = "gnutermcap"
	if target.startswith("darwin-"):
		# On Apple, `lib/termcap/ltcap.h` leaves `__private_extern__` as the
		# compiler's storage class, which is `extern` with hidden visibility:
		# `tparam.c`'s `__private_extern__ char *BC, *UP;` then only declares
		# them. Readline's `terminal.c` would define them, but not when
		# `NCURSES_VERSION` is defined, and the SDK's ncurses `<termcap.h>`,
		# which configure finds, defines it. So nothing defined `BC` or `UP`
		# and the link failed. Spelled away, the termcap library defines all
		# three, as it does on Linux, and readline none; hiding them is
		# nothing to a program that is one executable.
		stated["CPPFLAGS"] += " -D__private_extern__="
	return stated


def recipe(target: str) -> Recipe:
	tree = f"{{src}}/{BASH.unpacked}"
	binary = "{stage}/bin/bash"
	return Recipe(
		tool="bash",
		target=target,
		version=VERSION,
		pins=pins(DOWNLOADS),
		files={},
		environment=bash_environment(target),
		steps=(
			Unpack(BASH.label, BASH.archive),
			*(
				Run(
					BASH.label,
					"patch",
					("patch", "-p0", "--forward", "--batch", "-i", f"{{pinned}}/{patch.archive}"),
					tree,
				)
				for patch in PATCHES
			),
			Configure(
				BASH.label,
				(
					"./configure",
					# Nothing is installed from here: it only decides the paths
					# compiled in (what `--debugger` starts), the system's.
					"--prefix=/usr",
					# bash's own allocator does not build against musl, and musl's is what
					# Alpine's bash runs on.
					"--without-bash-malloc",
					# So that no libintl is looked for.
					"--disable-nls",
					*(("--enable-static-link",) if target.startswith("linux-") else ()),
				),
				tree,
			),
			Run(BASH.label, "compile", ("make", "-j{jobs}"), tree),
		),
		contents={"bin/bash": Entry(f"{tree}/bash", 0o755), **licenses(SOURCES)},
		checks=(
			*linkage(binary, target),
			Answers((binary, "--version"), stdout=rf"GNU bash, version {re.escape(VERSION)}\(.*"),
			# The one thing Claude Code asks of it: run a command string.
			Answers((binary, "-c", 'printf "%s" "$BASH_VERSION"'), stdout=rf"{re.escape(VERSION)}\(.*"),
		),
	)
