#!/usr/bin/env python3
"""The OpenSSH client DevHub carries for SSH Workspaces: its pins, the
configuration each design decision is in, and the checks the build runs on
what it made (`build_openssh.py`).

The build itself takes minutes and a network; these are the parts that are
easy to change here and impossible to notice until a person's ssh fails. What
performs them, and the tarball they make, is `build_recipe_test.py`'s.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import contextlib
import io
import re
import unittest
from pathlib import Path

from build_openssh import (
	GLIBC_CEILING,
	GLIBC_LIBRARIES,
	HELPERS,
	KERBEROS_LIBRARIES,
	LIBRESSL,
	OPENSSH,
	PROGRAMS,
	SOURCES,
	VERSION,
	libressl_flags,
	openssh_flags,
	recipe,
)
from build_recipe import Answers, Build, BuildFailed, Loads, Machine, Run, foreign_libraries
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
		self.assertEqual(VERSION, OPENSSH.version)

	def test_ships_the_client_and_its_pkcs11_helper_and_no_server(self) -> None:
		self.assertEqual(PROGRAMS, ("ssh",))
		self.assertEqual(HELPERS, ("ssh-pkcs11-helper",))


class Configuration(unittest.TestCase):
	TARGETS = ("darwin-arm64", "linux-x64")

	def test_compiles_in_no_build_directory(self) -> None:
		# The defaults compiled into the binary are the system's paths: the
		# helpers DevHub runs are named by environment (`bundledSsh.ts`).
		for target in self.TARGETS:
			flags = openssh_flags(target)
			self.assertIn("--prefix=/usr", flags)
			self.assertIn("--libexecdir=/usr/libexec", flags)
			self.assertIn("--sysconfdir=/etc/ssh", flags)

	def test_keeps_security_key_types_and_no_builtin_provider(self) -> None:
		# Q6: an agent-held -sk key needs the key types; phase 1 links no libfido2.
		for target in self.TARGETS:
			flags = openssh_flags(target)
			self.assertIn("--enable-security-key", flags)
			self.assertIn("--without-security-key-builtin", flags)
			self.assertIn("--with-pkcs11", flags)

	def test_gssapi_from_the_os_everywhere(self) -> None:
		# Q5, as reversed: the OS's Kerberos on both, so a distribution's own
		# `GSSAPIAuthentication yes` is an option ssh knows.
		for target in self.TARGETS:
			self.assertIn("--with-kerberos5=/usr", openssh_flags(target))
			self.assertNotIn("--without-kerberos5", openssh_flags(target))

	def test_links_the_checksummed_libressl_and_zlib(self) -> None:
		flags = openssh_flags("linux-x64")
		self.assertIn("--with-ssl-dir={prefix}", flags)
		self.assertIn("--with-zlib={prefix}", flags)
		self.assertIn("--without-libedit", flags)
		self.assertIn("--without-ldns", flags)

	def test_libressl_is_static_and_c_only(self) -> None:
		# Q4, and `--disable-asm` so the baseline-CPU check reads every byte.
		flags = libressl_flags("linux-x64")
		self.assertIn("--disable-shared", flags)
		self.assertIn("--enable-static", flags)
		self.assertIn("--disable-asm", flags)
		# The baseline-CPU check is Linux's: macOS keeps the assembly.
		self.assertNotIn("--disable-asm", libressl_flags("darwin-arm64"))

	def test_of_libressl_only_libcrypto_and_the_headers_are_made(self) -> None:
		# OpenSSH links nothing else of it, and its `make` in the top directory
		# also compiles libssl, libtls and the openssl program.
		for target in self.TARGETS:
			with self.subTest(target=target):
				made = [
					step.argv for step in recipe(target).steps if isinstance(step, Run) and step.package == LIBRESSL.label
				]
				self.assertEqual(
					made,
					[
						("make", "-j{jobs}", "-C", "crypto"),
						("make", "-C", "crypto", "install"),
						("make", "-C", "include", "install"),
					],
				)


class Version(unittest.TestCase):
	def test_reads_ssh_v(self) -> None:
		expected, silent = (check.stderr for check in recipe("linux-x64").checks if isinstance(check, Answers))
		assert expected is not None
		for said, right in (
			("OpenSSH_10.6p2, LibreSSL 4.4.1", True),
			("OpenSSH_10.6p21, LibreSSL 4.4.1", False),
			("OpenSSH_10.6p2, OpenSSL 3.5.0", False),
			("OpenSSH_9.9p1, LibreSSL 3.3.6", False),
		):
			with self.subTest(said=said):
				self.assertEqual(re.fullmatch(expected, said, re.DOTALL) is not None, right)
		# Every option a desktop's ssh_config sets is one it knows, without a word.
		self.assertEqual(silent, "")


class LinuxLinkage(unittest.TestCase):
	"""Q7: glibc, dynamically, and nothing else."""

	LDD = (
		"\tlinux-vdso.so.1 (0x00007ffd)\n"
		"\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f)\n"
		"\t/lib64/ld-linux-x86-64.so.2 (0x00007f)\n"
	)

	def foreign(self, listed: str) -> list[str]:
		return foreign_libraries(listed, (GLIBC_LIBRARIES, KERBEROS_LIBRARIES))

	def test_accepts_glibc_alone(self) -> None:
		self.assertEqual(self.foreign(self.LDD), [])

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
		self.assertEqual(self.foreign(listed), [])
		self.assertEqual(
			len(self.foreign(self.LDD + "\tlibgssapi.so.3 => /lib/libgssapi.so.3 (0x0)\n")), 1
		)

	def test_refuses_a_library_this_build_never_checksummed(self) -> None:
		listed = self.LDD + "\tlibcrypto.so.3 => /lib/x86_64-linux-gnu/libcrypto.so.3 (0x00007f)\n"
		self.assertEqual(len(self.foreign(listed)), 1)
		self.assertIn("libcrypto.so.3", self.foreign(listed)[0])
		listed = self.LDD + "\tlibcrypt.so.1 => /lib/x86_64-linux-gnu/libcrypt.so.1 (0x00007f)\n"
		self.assertEqual(len(self.foreign(listed)), 1)

	def test_refuses_a_glibc_newer_than_the_ceiling(self) -> None:
		built = recipe("linux-x64")
		checks = [check for check in built.checks if isinstance(check, Loads)]
		self.assertEqual([check.file for check in checks], ["{stage}/bin/ssh", "{stage}/libexec/ssh-pkcs11-helper"])
		linux = self.LDD

		def loads(newest: tuple[int, int]) -> None:
			class Told(Build):
				def ask(self, *argv: str) -> str:
					return linux if argv[0] == "ldd" else f"GLIBC_2.2.5\nGLIBC_{newest[0]}.{newest[1]}\n"

			machine = Machine(
				work=Path("/w"), downloads=Path("/d"), out=Path("/o"), variables={}, jobs=1, answers=None,
				log=io.StringIO(), step=lambda package, phase: contextlib.nullcontext(),
			)
			checks[0].perform(Told(built, machine))

		loads(GLIBC_CEILING)
		with self.assertRaisesRegex(BuildFailed, "the runner's glibc moved"):
			loads((GLIBC_CEILING[0], GLIBC_CEILING[1] + 1))


if __name__ == "__main__":
	unittest.main()
