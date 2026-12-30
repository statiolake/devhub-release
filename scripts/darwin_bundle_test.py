#!/usr/bin/env python3

from __future__ import annotations

import unittest

from darwin_bundle import (
	APP_NAME,
	BUNDLE_IDENTIFIER,
	COPYRIGHT,
	DOCUMENT_EXTENSIONS,
	ICON_FILE,
	MICROPHONE_USAGE,
	URL_SCHEME,
	document_types,
	hold_minimum_version,
	url_types,
)
from product_metadata import DARWIN_MINIMUM_VERSION, DESKTOP_DIR, REPO_ROOT


class DocumentTypes(unittest.TestCase):
	def test_offers_the_text_and_source_formats(self) -> None:
		extensions = {
			extension for entry in document_types() for extension in entry["CFBundleTypeExtensions"]
		}
		for wanted in ("md", "txt", "json", "toml", "ts", "py", "rs", "go", "sh"):
			self.assertIn(wanted, extensions)

	def test_ranks_every_type_alternate(self) -> None:
		self.assertEqual({entry["LSHandlerRank"] for entry in document_types()}, {"Alternate"})

	def test_opens_rather_than_views(self) -> None:
		self.assertEqual({entry["CFBundleTypeRole"] for entry in document_types()}, {"Editor"})

	def test_wears_devhubs_icon(self) -> None:
		self.assertEqual({entry["CFBundleTypeIconFile"] for entry in document_types()}, {ICON_FILE.name})

	def test_declares_each_extension_once(self) -> None:
		every = [extension for extensions in DOCUMENT_EXTENSIONS.values() for extension in extensions]
		self.assertEqual(len(every), len(set(every)))


class Identity(unittest.TestCase):
	def test_is_devhubs(self) -> None:
		self.assertEqual(APP_NAME, "DevHub")
		self.assertEqual(BUNDLE_IDENTIFIER, "net.statiolake.devhub")

	def test_names_licenses_holder(self) -> None:
		license_text = (REPO_ROOT / "LICENSE").read_text()
		holder = next(line for line in license_text.splitlines() if line.startswith("Copyright "))
		self.assertEqual(COPYRIGHT, f"{holder}. MIT licensed.")

	def test_asks_for_the_microphone_in_devhubs_words(self) -> None:
		self.assertIn("DevHub", MICROPHONE_USAGE)


class MinimumVersion(unittest.TestCase):

	def test_takes_the_electron_of_that_macos(self) -> None:
		hold_minimum_version({"LSMinimumSystemVersion": DARWIN_MINIMUM_VERSION})

	def test_refuses_another_and_says_what_to_set(self) -> None:
		with self.assertRaisesRegex(SystemExit, r"product\.json to 99\.0"):
			hold_minimum_version({"LSMinimumSystemVersion": "99.0"})


class UrlScheme(unittest.TestCase):

	def test_claims_the_devhub_scheme_once(self) -> None:
		link = (DESKTOP_DIR / "src" / "model" / "devhubLink.ts").read_text()
		self.assertIn(f'export const DEVHUB_SCHEME = "{URL_SCHEME}:";', link)
		self.assertEqual([scheme for entry in url_types() for scheme in entry["CFBundleURLSchemes"]], [URL_SCHEME])

	def test_is_named_under_devhubs_identifier(self) -> None:
		for entry in url_types():
			self.assertTrue(entry["CFBundleURLName"].startswith(f"{BUNDLE_IDENTIFIER}."))
			self.assertEqual(entry["CFBundleTypeRole"], "Viewer")


if __name__ == "__main__":
	unittest.main()
