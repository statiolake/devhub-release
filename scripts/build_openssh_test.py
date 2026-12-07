#!/usr/bin/env python3
"""The OpenSSH client DevHub carries for SSH Workspaces: its pins, the
configuration each design decision is in, and the checks the build runs on
what it made (`build_openssh.py`).

The build itself takes minutes and a network; these are the parts that are
easy to change here and impossible to notice until a person's ssh fails.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import build_openssh
from build_openssh import (
	GLIBC_CEILING,
	HELPERS,
	OPENSSH,
	PROGRAMS,
	SOURCES,
	check_layout,
	check_linkage,
	foreign_libraries,
	libressl_configure,
	openssh_configure,
	reports_version,
	tarball_name,
	top_level_dir,
	version_banner,
)
from build_tmux import pack
from product_metadata import PRODUCT


class Pins(unittest.TestCase):
	def test_every_source_states_a_sha256_and_is_fetched_over_https(self) -> None:
		for source in SOURCES:
			with self.subTest(source=source.name):
				self.assertRegex(source.sha256, r"^[0-9a-f]{64}$")
				self.assertTrue(source.url.startswith("https://"))
				self.assertIn(source.version, source.url)

	def test_product_pins_the_version_the_script_builds(self) -> None:
		# One fact: what the app expects `ssh -V` to say is what is built.
		self.assertEqual(PRODUCT["opensshVersion"], OPENSSH.version)
		self.assertEqual(version_banner(), f"OpenSSH_{OPENSSH.version}")

	def test_ships_the_client_and_its_pkcs11_helper_and_no_server(self) -> None:
		self.assertEqual(PROGRAMS, ("ssh",))
		self.assertEqual(HELPERS, ("ssh-pkcs11-helper",))


class Configuration(unittest.TestCase):
	def flags(self, os_name: str) -> list[str]:
		return openssh_configure(Path("/work/prefix"), os_name)

	def test_compiles_in_no_build_directory(self) -> None:
		# The defaults compiled into the binary are the system's paths: the
		# helpers DevHub runs are named by environment (`bundledSsh.ts`).
		for os_name in ("darwin", "linux"):
			flags = self.flags(os_name)
			self.assertIn("--prefix=/usr", flags)
			self.assertIn("--libexecdir=/usr/libexec", flags)
			self.assertIn("--sysconfdir=/etc/ssh", flags)

	def test_keeps_security_key_types_and_no_builtin_provider(self) -> None:
		# Q6: an agent-held -sk key needs the key types; phase 1 links no libfido2.
		for os_name in ("darwin", "linux"):
			flags = self.flags(os_name)
			self.assertIn("--enable-security-key", flags)
			self.assertIn("--without-security-key-builtin", flags)
			self.assertIn("--with-pkcs11", flags)

	def test_gssapi_from_the_os_everywhere(self) -> None:
		# Q5, as reversed: the OS's Kerberos on both, so a distribution's own
		# `GSSAPIAuthentication yes` is an option ssh knows.
		for os_name in ("darwin", "linux"):
			self.assertIn("--with-kerberos5=/usr", self.flags(os_name))
			self.assertNotIn("--without-kerberos5", self.flags(os_name))

	def test_links_the_checksummed_libressl_and_zlib(self) -> None:
		flags = self.flags("linux")
		self.assertIn("--with-ssl-dir=/work/prefix", flags)
		self.assertIn("--with-zlib=/work/prefix", flags)
		self.assertIn("--without-libedit", flags)
		self.assertIn("--without-ldns", flags)

	def test_libressl_is_static_and_c_only(self) -> None:
		# Q4, and `--disable-asm` so the baseline-CPU check reads every byte.
		flags = libressl_configure(Path("/work/prefix"), "linux")
		self.assertIn("--disable-shared", flags)
		self.assertIn("--enable-static", flags)
		self.assertIn("--disable-asm", flags)
		# The baseline-CPU check is Linux's: macOS keeps the assembly.
		self.assertNotIn("--disable-asm", libressl_configure(Path("/work/prefix"), "darwin"))


class Version(unittest.TestCase):
	def test_reads_ssh_v(self) -> None:
		self.assertTrue(reports_version("OpenSSH_10.6p2, LibreSSL 4.4.1", "10.6p2"))
		self.assertFalse(reports_version("OpenSSH_10.6p21, LibreSSL 4.4.1", "10.6p2"))
		self.assertFalse(reports_version("OpenSSH_9.9p1, LibreSSL 3.3.6", "10.6p2"))


class LinuxLinkage(unittest.TestCase):
	"""Q7: glibc, dynamically, and nothing else."""

	LDD = (
		"\tlinux-vdso.so.1 (0x00007ffd)\n"
		"\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f)\n"
		"\t/lib64/ld-linux-x86-64.so.2 (0x00007f)\n"
	)

	def test_accepts_glibc_alone(self) -> None:
		self.assertEqual(foreign_libraries(self.LDD), [])

	def test_accepts_the_os_kerberos_and_what_it_loads(self) -> None:
		listed = self.LDD + "".join(
			f"\t{name} => /lib/x86_64-linux-gnu/{name} (0x00007f)\n"
			for name in (
				"libgssapi_krb5.so.2",
				"libkrb5.so.3",
				"libk5crypto.so.3",
				"libcom_err.so.2",
				"libkrb5support.so.0",
				"libkeyutils.so.1",
			)
		)
		self.assertEqual(foreign_libraries(listed), [])
		self.assertEqual(
			len(foreign_libraries(self.LDD + "\tlibgssapi.so.3 => /lib/libgssapi.so.3 (0x0)\n")), 1
		)

	def test_refuses_a_library_this_build_never_checksummed(self) -> None:
		listed = self.LDD + "\tlibcrypto.so.3 => /lib/x86_64-linux-gnu/libcrypto.so.3 (0x00007f)\n"
		self.assertEqual(len(foreign_libraries(listed)), 1)
		self.assertIn("libcrypto.so.3", foreign_libraries(listed)[0])
		listed = self.LDD + "\tlibcrypt.so.1 => /lib/x86_64-linux-gnu/libcrypt.so.1 (0x00007f)\n"
		self.assertEqual(len(foreign_libraries(listed)), 1)

	def test_refuses_a_glibc_newer_than_the_ceiling(self) -> None:
		newer = (GLIBC_CEILING[0], GLIBC_CEILING[1] + 1)
		with mock.patch.object(
			build_openssh.subprocess, "run", return_value=mock.Mock(stdout=self.LDD)
		), mock.patch.object(build_openssh, "glibc_versions", return_value=[(2, 2, 5), newer]):
			with self.assertRaises(SystemExit) as raised:
				check_linkage(Path("ssh"), "linux")
		self.assertIn("the runner's glibc moved", str(raised.exception))
		with mock.patch.object(
			build_openssh.subprocess, "run", return_value=mock.Mock(stdout=self.LDD)
		), mock.patch.object(build_openssh, "glibc_versions", return_value=[(2, 2, 5), GLIBC_CEILING]):
			check_linkage(Path("ssh"), "linux")


class TarballLayout(unittest.TestCase):
	"""What `fetch-binaries.mjs` unpacks into `out/openssh` and the app runs."""

	def setUp(self) -> None:
		self.work = Path(tempfile.mkdtemp(prefix="openssh-test-"))
		self.addCleanup(lambda: shutil.rmtree(self.work, ignore_errors=True))
		self.staged = self.work / "staged"

	def write(self, relative: str, mode: int = 0o644) -> None:
		path = self.staged / relative
		path.parent.mkdir(parents=True, exist_ok=True)
		path.write_bytes(b"\0" * 16)
		path.chmod(mode)

	def complete(self) -> None:
		self.write("bin/ssh", 0o755)
		self.write("libexec/ssh-pkcs11-helper", 0o755)
		for source in SOURCES:
			self.write(f"licenses/{source.name}.txt")

	def packed(self) -> Path:
		tarball = self.work / tarball_name("linux", "x64", OPENSSH.version)
		pack(self.staged, tarball, top_level_dir("linux", "x64"))
		return tarball

	def test_accepts_what_the_build_stages(self) -> None:
		self.complete()
		self.assertEqual(check_layout(self.packed()), "devhub-openssh-linux-x64")

	def test_refuses_a_missing_or_unexecutable_helper(self) -> None:
		self.complete()
		(self.staged / "libexec" / "ssh-pkcs11-helper").chmod(0o644)
		with self.assertRaises(SystemExit):
			check_layout(self.packed())
		(self.staged / "libexec" / "ssh-pkcs11-helper").unlink()
		with self.assertRaises(SystemExit):
			check_layout(self.packed())

	def test_refuses_to_redistribute_without_the_licences(self) -> None:
		for source in SOURCES:
			with self.subTest(missing=source.name):
				self.complete()
				(self.staged / "licenses" / f"{source.name}.txt").unlink()
				with self.assertRaises(SystemExit):
					check_layout(self.packed())


if __name__ == "__main__":
	unittest.main()
