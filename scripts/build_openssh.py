#!/usr/bin/env python3
"""The build of the OpenSSH client DevHub runs for SSH Workspaces, on this machine,
as a recipe: `docs/remote-ssh.md`, "DevHub's own ssh". What is linked statically,
what comes from the OS, and why is in `docs/bundled-binaries.md`, "Where they
come from". Why each part is there:

- LibreSSL, since `--without-openssl` drops RSA and ECDSA and is marked experimental
  upstream; LibreSSL is OpenBSD's own library, the one OpenSSH is developed against.
- zlib, since without it `Compression yes` in a person's config is a fatal parse
  error.
- FIDO: security-key *types* are compiled in (an agent-held `-sk` key needs them in
  the key table), and no built-in provider.

Not claimed: a bit-for-bit reproducible build (macOS linkers embed a UUID).
`SOURCE_DATE_EPOCH` is set anyway.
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
	Unpack,
)
from build_sources import Source, pins  # noqa: E402
from build_tmux import MACHINES, environment, library, licenses, linkage  # noqa: E402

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
DOWNLOADS = SOURCES

PROGRAMS = ("ssh",)
HELPERS = ("ssh-pkcs11-helper",)

VERSION = OPENSSH.version

# Ubuntu 24.04's glibc. A binary linked there refers to
# `__libc_start_main@GLIBC_2.34` and, under `_GNU_SOURCE`, to the C23
# `__isoc23_strtol@GLIBC_2.38`. A runner that moves to a newer glibc fails the
# build instead of raising the floor quietly.
GLIBC_CEILING = (2, 39)

# `libcrypt` is not among glibc's own: it is libxcrypt's.
GLIBC_LIBRARIES = (
	r"linux-vdso\.so\.1|ld-linux-(x86-64|aarch64)\.so\.[12]|"
	r"lib(c|m|dl|pthread|resolv|rt|util)\.so\.[0-9]+"
)

# The OS's MIT Kerberos and what it loads in turn, by the sonames the OS's
# packages install: `ldd` lists every library, not only the ones ssh names.
KERBEROS_LIBRARIES = (
	r"lib(gssapi_krb5\.so\.2|krb5\.so\.3|k5crypto\.so\.3|com_err\.so\.2|"
	r"krb5support\.so\.0|keyutils\.so\.1)"
)


# Options this build must parse without a word: `-G` prints "Unsupported option"
# for any it was built without.
KNOWN_OPTIONS = (
	"GSSAPIAuthentication=yes",
	"GSSAPIDelegateCredentials=no",
	"Compression=yes",
	"PKCS11Provider=none",
)


def openssh_environment(target: str) -> dict[str, str]:
	return {
		**environment(target, linux_compiler="cc"),
		"SOURCE_DATE_EPOCH": "1793836800",  # 2026-11-05, OpenSSH 10.6p2's day
	}


def libressl_flags(target: str) -> tuple[str, ...]:
	return (
		"--disable-shared",
		"--enable-static",
		"--disable-tests",
		"--with-openssldir=/etc/ssl",
		# What each object was compiled from is for a second `make` in the same
		# tree, and every build starts from an empty one.
		"--disable-dependency-tracking",
		# C only, so that `check_baseline_cpu.py --disasm` can hold it: LibreSSL's
		# assembly dispatches to AVX at runtime, which that check, Linux's alone,
		# refuses.
		*(("--disable-asm",) if target.startswith("linux-") else ()),
	)


def libressl(target: str) -> tuple:
	tree = f"{{src}}/{LIBRESSL.unpacked}"
	return (
		Configure(LIBRESSL.label, ("./configure", "--prefix={prefix}", *libressl_flags(target)), tree),
		Run(LIBRESSL.label, "compile", ("make", "-j{jobs}", "-C", "crypto"), tree),
		Run(LIBRESSL.label, "install", ("make", "-C", "crypto", "install"), tree),
		Run(LIBRESSL.label, "install", ("make", "-C", "include", "install"), tree),
	)


def openssh_flags(target: str) -> tuple[str, ...]:
	return (
		# Nothing is installed from here: the prefix only decides the paths compiled
		# in as defaults.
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
					linkage(f"{{stage}}/{place}", target)
					if os_name == "darwin"
					else (
						Loads(f"{{stage}}/{place}", (GLIBC_LIBRARIES, KERBEROS_LIBRARIES), GLIBC_CEILING),
						Baseline(f"{{stage}}/{place}", MACHINES[arch]),
					)
				)
			),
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
