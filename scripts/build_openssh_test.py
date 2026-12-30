#!/usr/bin/env python3
"""The build itself takes minutes and a network; these are the parts that are
easy to change here and impossible to notice until a person's ssh fails.
"""

from __future__ import annotations

import re
import unittest

from build_openssh import (
	GLIBC_CEILING,
	GLIBC_LIBRARIES,
	HELPERS,
	KERBEROS_LIBRARIES,
	LIBRESSL,
	PROGRAMS,
	libressl_flags,
	openssh_flags,
	recipe,
)
from build_recipe import Answers, BuildFailed, Loads, Run, foreign_libraries
from build_recipe_test import told


class Pins(unittest.TestCase):
	def test_ships_the_client_and_its_pkcs11_helper_and_no_server(self) -> None:
		self.assertEqual(PROGRAMS, ("ssh",))
		self.assertEqual(HELPERS, ("ssh-pkcs11-helper",))


class Configuration(unittest.TestCase):
	TARGETS = ("darwin-arm64", "linux-x64")

	def test_compiles_in_no_build_directory(self) -> None:
		for target in self.TARGETS:
			flags = openssh_flags(target)
			self.assertIn("--prefix=/usr", flags)
			self.assertIn("--libexecdir=/usr/libexec", flags)
			self.assertIn("--sysconfdir=/etc/ssh", flags)

	def test_keeps_security_key_types_and_no_builtin_provider(self) -> None:
		for target in self.TARGETS:
			flags = openssh_flags(target)
			self.assertIn("--enable-security-key", flags)
			self.assertIn("--without-security-key-builtin", flags)
			self.assertIn("--with-pkcs11", flags)

	def test_gssapi_from_the_os_everywhere(self) -> None:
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
		flags = libressl_flags("linux-x64")
		self.assertIn("--disable-shared", flags)
		self.assertIn("--enable-static", flags)
		self.assertIn("--disable-asm", flags)
		self.assertNotIn("--disable-asm", libressl_flags("darwin-arm64"))

	def test_of_libressl_only_libcrypto_and_the_headers_are_made(self) -> None:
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
		self.assertEqual(silent, "")


class LinuxLinkage(unittest.TestCase):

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

		def loads(newest: tuple[int, int]) -> None:
			symbols = f"GLIBC_2.2.5\nGLIBC_{newest[0]}.{newest[1]}\n"
			checks[0].perform(told(built, ldd=self.LDD, objdump=symbols))

		loads(GLIBC_CEILING)
		with self.assertRaisesRegex(BuildFailed, "the runner's glibc moved"):
			loads((GLIBC_CEILING[0], GLIBC_CEILING[1] + 1))


if __name__ == "__main__":
	unittest.main()
