#!/usr/bin/env python3
"""The build of the OpenSSH client DevHub runs for SSH Workspaces, on this machine.

This script builds nothing itself: `recipe` states the whole build as data,
and `scripts/build_tools.py` performs it (`build_recipe.py`).

Every ssh `SshRuntime` starts — the master, every command, `-G`, `-O
check|exit|forward|cancel`, the hub, a terminal's `ssh -tt`, the Tailscale
hold, the one-off connection beside a full master — is this one, named by its
absolute path (`apps/desktop/src/main/runtime/bundledSsh.ts`). Never the
`ssh` that happens to come first on the PATH: on one Mac that was Apple's
patched OpenSSH, on the next Homebrew's, and what DevHub parses out of ssh
(`-G`'s expanded `controlpath`, the mux client's errors, Tailscale's banner)
differed between them. One pinned version is a version the tests are about.

It is built here, beside tmux and bash for every app build
(`build_tools.py`), and unpacked into `out/openssh` by the app build
(`apps/desktop/scripts/fetch-binaries.mjs`). It is for *this machine* only:
it is not a host tool and never goes to an SSH host.

## What is linked, and how

- **OpenSSH portable**, the client only: `ssh` and `ssh-pkcs11-helper`.
- **LibreSSL, static.** `--without-openssl` drops RSA and ECDSA and is
  marked experimental upstream; LibreSSL is OpenBSD's own library, the one
  OpenSSH is developed against. On Linux `--disable-asm`: every byte is C,
  compiled for the baseline CPU, so `check_baseline_cpu.py --disasm` holds it
  like tmux (its assembly dispatches to AVX at runtime, which that check
  refuses). That check is Linux's alone, so macOS keeps LibreSSL's assembly.
  Only its libcrypto is built, with the headers (`libressl`): OpenSSH uses
  nothing of libssl, libtls and LibreSSL's own programs, which are half of
  what `make` there compiles.
- **zlib, static.** Without it `Compression yes` in a person's config is a
  fatal parse error.
- **The C library: dynamic.** macOS has no static libc (as for tmux). On Linux
  this is glibc, dynamically, and not tmux's static musl: tmux goes to hosts
  whose libc is unknown, this ssh runs on the desktop. A static musl client
  cannot resolve an LDAP/sssd user (`getpwuid` without NSS: ssh finds
  `~/.ssh` through `pw_dir`, not `$HOME`) and has no `dlopen`, which PKCS#11
  needs. `Loads` allows only glibc's own libraries and the OS's Kerberos
  (below), and a glibc symbol version no newer than `GLIBC_CEILING`.
- **GSSAPI, from the OS.** On macOS its Kerberos framework (`/System/...`,
  allowed by `SystemOnly`); on Linux MIT Kerberos's
  `libgssapi_krb5.so.2`, dynamically (`libkrb5-dev` to build,
  `libgssapi-krb5-2` to run: on every desktop Ubuntu). Without it,
  `GSSAPIAuthentication`, which Debian's and Ubuntu's own
  `/etc/ssh/ssh_config` set, draws "Unsupported option" before every ssh's
  output, and a host that wants Kerberos cannot be reached.
- **PKCS#11**: on, with `ssh-pkcs11-helper` shipped.
- **FIDO**: security-key *types* are compiled in (an agent-held `-sk` key
  needs them in the key table), no built-in provider and no
  `ssh-sk-helper` in phase 1. DevHub names the helpers by environment
  (`SSH_PKCS11_HELPER`, `SSH_SK_HELPER`), since the app can be moved and no
  compiled-in path into it is right.
- `--sysconfdir=/etc/ssh`: the machine's `/etc/ssh/ssh_config` and
  `ssh_known_hosts` are read as the system's own ssh reads them.

Not claimed: a bit-for-bit reproducible build (macOS linkers embed a UUID).
`SOURCE_DATE_EPOCH` is set anyway. What DevHub guarantees is that the bytes it
ships are the bytes built from these pins, in the same run as the app
(`build_tools.py`, `.github/workflows/tools.yml`).

There is no cross-build, as for tmux: the build runs the binary it made.

    scripts/build_tools.py --tools openssh --out-dir dist      builds this machine's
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
	Loads,
	Recipe,
	Run,
	SystemOnly,
	Unpack,
)
from build_sources import Source, pins  # noqa: E402
from build_tmux import MACHINES, environment, library, licenses  # noqa: E402

# OpenSSH 10.6p2 (2026-11-05) is the newest portable release. Its digest is the
# one Homebrew's formula pins for the same file from the same CDN; the tarball
# that was built here (cdn.openbsd.org was out of reach) came from
# tarballs.nixos.org, addressed by that digest, and matched it. The release's
# own signature (`RELEASE_KEY.asc`) was not checked where this was written: the
# owner checks it once, by hand, before a published build carries it.
OPENSSH = Source(
	name="openssh",
	version="10.6p2",
	url="https://cdn.openbsd.org/pub/OpenBSD/OpenSSH/portable/openssh-10.6p2.tar.gz",
	sha256="9ae44872090cf2f06b3cf9ff147e7f16f309671340763ed2f99248398ae29d5b",
	license_file="LICENCE",
)

# LibreSSL 4.4.1, the stable series Homebrew's formula pins (the same digest).
# The libressl-portable GitHub release carries the same bytes as OpenBSD's
# mirror, and is the one reachable from more places.
LIBRESSL = Source(
	name="libressl",
	version="4.4.1",
	url="https://github.com/libressl/portable/releases/download/v4.4.1/libressl-4.4.1.tar.gz",
	sha256="290cdf1b53c086255dc302f118b98602a444e9ae6d11e9bfdd8c9b1b60aa3a22",
	license_file="COPYING",
)

# zlib 1.4, from its own GitHub release (zlib.net moves a release's URL when the
# next one comes out). The digest is Homebrew's pin for the same file.
ZLIB = Source(
	name="zlib",
	version="1.4",
	url="https://github.com/madler/zlib/releases/download/v1.4/zlib-1.4.tar.gz",
	sha256="02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584",
	license_file="LICENSE",
)

# Built in this order: OpenSSH links the other two.
SOURCES = (ZLIB, LIBRESSL, OPENSSH)
# Every file the build downloads.
DOWNLOADS = SOURCES

# What the tarball's `bin/` and `libexec/` hold.
PROGRAMS = ("ssh",)
HELPERS = ("ssh-pkcs11-helper",)

# What `product.json` pins, and what the first word of `ssh -V` ends with.
VERSION = OPENSSH.version

# The newest glibc symbol version the Linux ssh may need. Ubuntu 24.04's glibc
# (2.39), the tools runners' (`tools.yml`) and build container's
# (`tools-build.Dockerfile`): a binary linked there refers to
# `__libc_start_main@GLIBC_2.34` and, under `_GNU_SOURCE`, to the C23
# `__isoc23_strtol@GLIBC_2.38`, so it cannot be held to Electron 43's own
# floor (GLIBC_2.25) without building against an older glibc. DevHub's Linux
# builds run from source, on CI and on the machines its tests run on, all of
# them 24.04 or newer; this ceiling makes a runner that moves to a newer glibc
# fail the build instead of raising the floor quietly.
GLIBC_CEILING = (2, 39)

# glibc's own libraries, which the Linux ssh may load: everything else is
# linked in, but Kerberos. libcrypt is libxcrypt's, not glibc's, and is not
# allowed.
GLIBC_LIBRARIES = (
	r"linux-vdso\.so\.1|ld-linux-(x86-64|aarch64)\.so\.[12]|"
	r"lib(c|m|dl|pthread|resolv|rt|util)\.so\.[0-9]+"
)

# The OS's MIT Kerberos, for GSSAPI, and what it loads in turn (`ldd` lists
# every library, not only the ones ssh names): named one by one, by the
# soname the OS's packages install.
KERBEROS_LIBRARIES = (
	r"lib(gssapi_krb5\.so\.2|krb5\.so\.3|k5crypto\.so\.3|com_err\.so\.2|"
	r"krb5support\.so\.0|keyutils\.so\.1)"
)


# Options this build must parse without a word: GSSAPI (Q5), compression, and
# PKCS#11 (`-G` prints "Unsupported option" for any it was built without).
# GSSAPI above all: Debian's and Ubuntu's own ssh_config sets it.
KNOWN_OPTIONS = (
	"GSSAPIAuthentication=yes",
	"GSSAPIDelegateCredentials=no",
	"Compression=yes",
	"PKCS11Provider=none",
)


def openssh_environment(target: str) -> dict[str, str]:
	"""`build_tmux.environment` with the system C compiler, not musl-gcc (see the module docstring).

	As for tmux, `PKG_CONFIG_LIBDIR` hides the machine's own libraries: a
	runner with `libfido2-dev` or `libedit-dev` installed must not produce an
	ssh linked against a library this build never checksummed.
	"""
	return {
		**environment(target, linux_compiler="cc"),
		"SOURCE_DATE_EPOCH": "1762300800",  # 2026-11-05, OpenSSH 10.6p2's day
	}


def libressl_flags(target: str) -> tuple[str, ...]:
	return (
		"--disable-shared",
		"--enable-static",
		"--disable-tests",
		# Where libcrypto looks for its configuration and certificates: the
		# system's directory, which only root writes. OpenSSH asks for neither;
		# the default is a directory of the build, compiled into the program.
		"--with-openssldir=/etc/ssl",
		# What each object was compiled from is for a second `make` in the same
		# tree, and every build starts from an empty one.
		"--disable-dependency-tracking",
		# C only, for the baseline-CPU check: see the module docstring.
		*(("--disable-asm",) if target.startswith("linux-") else ()),
	)


def libressl(target: str) -> tuple:
	"""LibreSSL's libcrypto and its headers, in the prefix OpenSSH links: nothing else of it is made."""
	tree = f"{{src}}/{LIBRESSL.unpacked}"
	return (
		Configure(LIBRESSL.label, ("./configure", "--prefix={prefix}", *libressl_flags(target)), tree),
		Run(LIBRESSL.label, "compile", ("make", "-j{jobs}", "-C", "crypto"), tree),
		Run(LIBRESSL.label, "install", ("make", "-C", "crypto", "install"), tree),
		Run(LIBRESSL.label, "install", ("make", "-C", "include", "install"), tree),
	)


def openssh_flags(target: str) -> tuple[str, ...]:
	"""The client's configure flags, each for a reason the module docstring gives."""
	return (
		# Nothing is installed from here (the two programs are taken from the
		# tree), so the prefix only decides the paths compiled in as defaults:
		# the system's usual ones, never a build directory. DevHub names its own
		# helpers by environment (`SSH_PKCS11_HELPER`, `SSH_SK_HELPER`).
		"--prefix=/usr",
		"--libexecdir=/usr/libexec",
		"--sysconfdir=/etc/ssh",
		"--with-ssl-dir={prefix}",
		"--with-zlib={prefix}",
		"--with-pkcs11",
		"--enable-security-key",
		"--without-security-key-builtin",
		"--without-libedit",
		"--without-ldns",
		"--without-pam",
		"--without-selinux",
		"--without-audit",
		"--with-kerberos5=/usr",
		*(("--with-xauth=/opt/X11/bin/xauth",) if target.startswith("darwin-") else ()),
	)


def recipe(target: str) -> Recipe:
	"""The whole build of `target`'s ssh: the client and its PKCS#11 helper, and nothing of the server."""
	os_name, _, arch = target.partition("-")
	tree = f"{{src}}/{OPENSSH.unpacked}"
	programs = {**{f"bin/{name}": name for name in PROGRAMS}, **{f"libexec/{name}": name for name in HELPERS}}
	ssh = "{stage}/bin/ssh"
	return Recipe(
		tool="openssh",
		target=target,
		version=VERSION,
		pins=pins(DOWNLOADS),
		files={},
		environment=openssh_environment(target),
		steps=(
			*(Unpack(source.label, source.archive) for source in SOURCES),
			*library(ZLIB, "--static"),
			*libressl(target),
			Configure(OPENSSH.label, ("./configure", *openssh_flags(target)), tree),
			Run(OPENSSH.label, "compile", ("make", "-j{jobs}", *PROGRAMS, *HELPERS), tree),
		),
		contents={
			**{place: Entry(f"{tree}/{name}", 0o755) for place, name in programs.items()},
			**licenses(SOURCES),
		},
		checks=(
			*(
				check
				for place in programs
				for check in (
					(SystemOnly(f"{{stage}}/{place}"),)
					if os_name == "darwin"
					else (
						Loads(f"{{stage}}/{place}", (GLIBC_LIBRARIES, KERBEROS_LIBRARIES), GLIBC_CEILING),
						Baseline(f"{{stage}}/{place}", MACHINES[arch]),
					)
				)
			),
			# `OpenSSH_10.6p2, LibreSSL 4.4.1`
			Answers(
				(ssh, "-V"),
				stderr=rf"{re.escape(f'OpenSSH_{VERSION}')}, .*{re.escape(f'LibreSSL {LIBRESSL.version}')}.*",
			),
			Answers(
				(ssh, "-F", "none", *(word for option in KNOWN_OPTIONS for word in ("-o", option)), "-T", "-G", "host"),
				stderr="",
			),
		),
	)
