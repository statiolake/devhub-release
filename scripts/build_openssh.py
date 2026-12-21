#!/usr/bin/env python3
"""Build the OpenSSH client DevHub runs for SSH Workspaces, on this machine.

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
- **zlib, static.** Without it `Compression yes` in a person's config is a
  fatal parse error.
- **The C library: dynamic.** macOS has no static libc (as for tmux). On Linux
  this is glibc, dynamically, and not tmux's static musl: tmux goes to hosts
  whose libc is unknown, this ssh runs on the desktop. A static musl client
  cannot resolve an LDAP/sssd user (`getpwuid` without NSS: ssh finds
  `~/.ssh` through `pw_dir`, not `$HOME`) and has no `dlopen`, which PKCS#11
  needs. `verify` allows only glibc's own libraries and the OS's Kerberos
  (below), and a glibc symbol version no newer than `GLIBC_CEILING`.
- **GSSAPI, from the OS.** On macOS its Kerberos framework (`/System/...`,
  allowed by `check_system_only`); on Linux MIT Kerberos's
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

There is no cross-build, as for tmux: `verify` runs the binary it made.

    scripts/build_openssh.py [--out-dir dist]
"""

from __future__ import annotations

import argparse
import os
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_tmux import (  # noqa: E402
	MACOSX_DEPLOYMENT_TARGET,
	REPO_ROOT,
	TARGETS,
	Source,
	check_baseline,
	check_system_only,
	check_tool_layout,
	configure,
	fetch,
	host_target,
	make_jobs,
	pack,
	run,
	unpack,
)
from check_baseline_cpu import BASELINE_CFLAGS  # noqa: E402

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

# What the tarball's `bin/` and `libexec/` hold.
PROGRAMS = ("ssh",)
HELPERS = ("ssh-pkcs11-helper",)

# What `ssh -V` says first: OpenSSH's own spelling of the pinned version.
def version_banner(version: str = OPENSSH.version) -> str:
	return f"OpenSSH_{version}"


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
GLIBC_LIBRARIES = re.compile(
	r"^(linux-vdso\.so\.1|ld-linux-(x86-64|aarch64)\.so\.[12]|"
	r"lib(c|m|dl|pthread|resolv|rt|util)\.so\.[0-9]+)$"
)

# The OS's MIT Kerberos, for GSSAPI, and what it loads in turn (`ldd` lists
# every library, not only the ones ssh names): named one by one, by the
# soname the OS's packages install.
KERBEROS_LIBRARIES = re.compile(
	r"^lib(gssapi_krb5\.so\.2|krb5\.so\.3|k5crypto\.so\.3|com_err\.so\.2|"
	r"krb5support\.so\.0|keyutils\.so\.1)$"
)


# Options this build must parse without a word: GSSAPI (Q5), compression, and
# PKCS#11 (`-G` prints "Unsupported option" for any it was built without).
KNOWN_OPTIONS = (
	"GSSAPIAuthentication=yes",
	"GSSAPIDelegateCredentials=no",
	"Compression=yes",
	"PKCS11Provider=none",
)


def tarball_name(os_name: str, arch: str, version: str) -> str:
	"""This tool's tarball, as DevHub's tools tarball carries it (`build_tools.py`)."""
	return f"devhub-openssh-{os_name}-{arch}-{version}.tar.gz"


def top_level_dir(os_name: str, arch: str) -> str:
	return f"devhub-openssh-{os_name}-{arch}"


def openssh_env(os_name: str, prefix: Path) -> dict[str, str]:
	"""The environment all three configures run in.

	The system C compiler, not musl-gcc (see the module docstring). As for tmux,
	`PKG_CONFIG_LIBDIR` hides the machine's own libraries: a runner with
	`libfido2-dev` or `libedit-dev` installed must not produce an ssh linked
	against a library this script never checksummed.
	"""
	env = dict(os.environ)
	env["CC"] = "cc"
	env["PKG_CONFIG_PATH"] = str(prefix / "lib" / "pkgconfig")
	env["PKG_CONFIG_LIBDIR"] = str(prefix / "lib" / "pkgconfig")
	env["CPPFLAGS"] = f"-I{prefix / 'include'}"
	env["LDFLAGS"] = f"-L{prefix / 'lib'}"
	env.setdefault("SOURCE_DATE_EPOCH", "1762300800")  # 2026-11-05, OpenSSH 10.6p2's day
	if os_name == "linux":
		env["CFLAGS"] = BASELINE_CFLAGS.get(platform.machine(), "-O2")
	if os_name == "darwin":
		env["MACOSX_DEPLOYMENT_TARGET"] = MACOSX_DEPLOYMENT_TARGET
	return env


def zlib_configure(prefix: Path) -> list[str]:
	return ["./configure", f"--prefix={prefix}", "--static"]


def libressl_configure(prefix: Path, os_name: str) -> list[str]:
	flags = [
		"./configure",
		f"--prefix={prefix}",
		"--disable-shared",
		"--enable-static",
		"--disable-tests",
	]
	if os_name == "linux":
		# C only, for the baseline-CPU check: see the module docstring.
		flags.append("--disable-asm")
	return flags


def openssh_configure(prefix: Path, os_name: str) -> list[str]:
	"""The client's configure flags, each for a reason the module docstring gives."""
	flags = [
		"./configure",
		# Nothing is installed from here (`stage` copies the two programs), so
		# the prefix only decides the paths compiled in as defaults: the
		# system's usual ones, never a build directory. DevHub names its own
		# helpers by environment (`SSH_PKCS11_HELPER`, `SSH_SK_HELPER`).
		"--prefix=/usr",
		"--libexecdir=/usr/libexec",
		"--sysconfdir=/etc/ssh",
		f"--with-ssl-dir={prefix}",
		f"--with-zlib={prefix}",
		"--with-pkcs11",
		"--enable-security-key",
		"--without-security-key-builtin",
		"--without-libedit",
		"--without-ldns",
		"--without-pam",
		"--without-selinux",
		"--without-audit",
	]
	if os_name == "darwin":
		flags += ["--with-kerberos5=/usr", "--with-xauth=/opt/X11/bin/xauth"]
	else:
		flags += ["--with-kerberos5=/usr"]
	return flags


def build_library(source: Source, tree: Path, command: list[str], env: dict[str, str]) -> None:
	print(f"{source.name} {source.version}")
	configure(command, tree, env, (source.sha256 for source in SOURCES))
	run(["make", f"-j{make_jobs()}"], tree, env)
	run(["make", "install"], tree, env)


def build_openssh(tree: Path, prefix: Path, env: dict[str, str], os_name: str) -> Path:
	"""The client and its PKCS#11 helper, and nothing of the server."""
	print(f"openssh {OPENSSH.version}")
	configure(openssh_configure(prefix, os_name), tree, env, (source.sha256 for source in SOURCES))
	run(["make", f"-j{make_jobs()}", *PROGRAMS, *HELPERS], tree, env)
	for name in (*PROGRAMS, *HELPERS):
		if not (tree / name).is_file():
			raise SystemExit(f"openssh's make produced no {tree / name}")
	return tree


def stage(tree: Path, licenses: dict[str, Path], into: Path) -> None:
	"""`bin/ssh`, `libexec/<helpers>` and the licences, each program 0755."""
	if into.exists():
		shutil.rmtree(into)
	for directory, names in (("bin", PROGRAMS), ("libexec", HELPERS)):
		(into / directory).mkdir(parents=True)
		for name in names:
			shutil.copy2(tree / name, into / directory / name)
			(into / directory / name).chmod(0o755)
	(into / "licenses").mkdir()
	for name, path in licenses.items():
		shutil.copy2(path, into / "licenses" / f"{name}.txt")


def glibc_versions(binary: Path) -> list[tuple[int, ...]]:
	"""Every `GLIBC_x.y` symbol version `binary` refers to."""
	dynamic = subprocess.run(
		["objdump", "-T", str(binary)], capture_output=True, text=True, check=True
	).stdout
	found = {tuple(int(part) for part in m.split(".")) for m in re.findall(r"GLIBC_([0-9.]+)", dynamic)}
	return sorted(found)


def foreign_libraries(ldd_output: str) -> list[str]:
	"""The libraries `ldd` lists that are neither glibc's nor the OS's Kerberos."""
	foreign = []
	for line in ldd_output.splitlines():
		name = Path(line.strip().split(" ", 1)[0]).name
		if name and not (GLIBC_LIBRARIES.match(name) or KERBEROS_LIBRARIES.match(name)):
			foreign.append(line.strip())
	return foreign


def check_linkage(binary: Path, os_name: str) -> None:
	"""Only the OS's libraries, and on Linux no glibc newer than the ceiling."""
	if os_name == "darwin":
		check_system_only(binary)
		return
	listed = subprocess.run(["ldd", str(binary)], capture_output=True, text=True, check=True).stdout
	foreign = foreign_libraries(listed)
	if foreign:
		raise SystemExit(
			f"{binary} loads libraries other than glibc's and Kerberos's:\n  "
			+ "\n  ".join(foreign)
			+ "\nLibreSSL and zlib are linked in; anything else is a library this "
			"build never checksummed."
		)
	newest = glibc_versions(binary)[-1]
	if newest > GLIBC_CEILING:
		raise SystemExit(
			f"{binary} needs GLIBC_{'.'.join(map(str, newest))}, newer than the "
			f"GLIBC_{'.'.join(map(str, GLIBC_CEILING))} it is held to: the runner's glibc moved."
		)
	print(f"  glibc and Kerberos only, GLIBC_{'.'.join(map(str, newest))} at most")


def reports_version(said: str, version: str) -> bool:
	"""Whether `ssh -V`'s stderr is the pinned OpenSSH: `OpenSSH_10.6p2, LibreSSL 4.4.1`."""
	return said.startswith(f"{version_banner(version)},") or said.strip() == version_banner(version)


def verify(staged: Path, os_name: str) -> None:
	"""Ask every program what it is, and what it loads, before it goes anywhere."""
	for directory, names in (("bin", PROGRAMS), ("libexec", HELPERS)):
		for name in names:
			binary = staged / directory / name
			check_linkage(binary, os_name)
			check_baseline(binary, os_name)
	said = subprocess.run(
		[str(staged / "bin" / "ssh"), "-V"], capture_output=True, text=True, check=True, env={}
	).stderr.strip()
	if not reports_version(said, OPENSSH.version):
		raise SystemExit(f"expected `{version_banner()}` from ssh -V, got {said!r}")
	if f"LibreSSL {LIBRESSL.version}" not in said:
		raise SystemExit(f"expected LibreSSL {LIBRESSL.version} in ssh -V, got {said!r}")
	print(f"  {said}")
	# Every option a desktop's own ssh_config sets is one this build knows:
	# GSSAPI above all (Debian's and Ubuntu's `GSSAPIAuthentication yes`).
	asked = subprocess.run(
		[str(staged / "bin" / "ssh"), "-F", "none", *(arg for option in KNOWN_OPTIONS for arg in ("-o", option)), "-T", "-G", "host"],
		capture_output=True,
		text=True,
		env={},
	)
	if asked.returncode != 0 or asked.stderr.strip():
		raise SystemExit(f"ssh -G refused an option it must know: {asked.stderr.strip()!r}")


def check_layout(tarball: Path) -> str:
	"""Read the tarball back: one directory, `bin/ssh`, the helper, the licences."""
	root = check_tool_layout(tarball, "ssh", (source.name for source in SOURCES))
	import tarfile

	with tarfile.open(tarball) as archive:
		by_name = {member.name: member for member in archive.getmembers()}
	for helper in HELPERS:
		member = by_name.get(f"{root}/libexec/{helper}")
		if member is None or not member.isfile() or member.mode & 0o111 != 0o111:
			raise SystemExit(f"{tarball.name} has no executable {root}/libexec/{helper}")
	return root


def build(target: str, out_dir: Path, work: Path) -> Path:
	"""Build this machine's target end to end and return the tarball."""
	os_name, _, arch = target.partition("-")
	if target != host_target():
		raise SystemExit(
			f"cannot build {target} on {host_target()}: there is no cross-build here, "
			"and verify runs the ssh it made. scripts/build_tools.py builds it in a container of that architecture."
		)
	prefix = work / "prefix"
	staged = work / top_level_dir(os_name, arch)
	env = openssh_env(os_name, prefix)
	unpacked = {}
	for source in SOURCES:
		archive = fetch(source, work / "downloads")
		unpacked[source.name] = unpack(archive, work / "src")
	build_library(ZLIB, unpacked["zlib"], zlib_configure(prefix), env)
	build_library(LIBRESSL, unpacked["libressl"], libressl_configure(prefix, os_name), env)
	tree = build_openssh(unpacked["openssh"], prefix, env, os_name)
	stage(
		tree,
		{source.name: unpacked[source.name] / source.license_file for source in SOURCES},
		staged,
	)
	verify(staged, os_name)
	tarball = out_dir / tarball_name(os_name, arch, OPENSSH.version)
	pack(staged, tarball, top_level_dir(os_name, arch))
	check_layout(tarball)
	print(f"{tarball.name}: {tarball.stat().st_size / 1e6:.1f} MB")
	return tarball


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
	parser.add_argument("target", nargs="?", choices=TARGETS)
	parser.add_argument("--print-version", action="store_true", help="print the pinned version")
	parser.add_argument("--out-dir", type=Path, default=REPO_ROOT / "dist")
	parser.add_argument(
		"--work-dir",
		type=Path,
		default=REPO_ROOT / "openssh-build",
		help="where the sources are unpacked and built (gitignored)",
	)
	args = parser.parse_args()
	if args.print_version:
		print(OPENSSH.version)
		return 0
	target = args.target or host_target()
	build(target, args.out_dir, args.work_dir / target)
	return 0


if __name__ == "__main__":
	sys.exit(main())
