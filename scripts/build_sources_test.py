#!/usr/bin/env python3
"""Fetching what DevHub's tools are built from (`build_sources.py`).

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import hashlib
import http.client
import io
import socket
import tempfile
import threading
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import build_sources
from build_sources import DOWNLOADS_AT_ONCE, SILENCE_SECONDS, Source, download, fetch, fetch_all


class Download(unittest.TestCase):
	"""A server that could not answer now is asked again; any other answer is final."""

	def answers(self, *outcomes):
		calls = []

		def opener(url, timeout):
			self.assertEqual(timeout, SILENCE_SECONDS)
			calls.append(url)
			outcome = outcomes[len(calls) - 1]
			if isinstance(outcome, Exception):
				raise outcome
			return io.BytesIO(outcome)

		return opener, calls

	def gateway(self, code: int = 504) -> urllib.error.HTTPError:
		return urllib.error.HTTPError("https://x/a", code, "Gateway Time-out", {}, None)

	def test_a_5xx_or_an_unreachable_server_is_asked_again(self) -> None:
		opener, calls = self.answers(
			self.gateway(), urllib.error.URLError("reset"), b"bytes"
		)
		waits, said = [], []
		self.assertEqual(download("https://x/a", wait=waits.append, opener=opener, say=said.append), b"bytes")
		self.assertEqual(len(said), 2)
		self.assertEqual(len(calls), 3)
		self.assertEqual(waits, [2, 4])

	def test_a_file_that_stops_half_way_is_asked_for_again(self) -> None:
		class Broken(io.BytesIO):
			def __init__(self, error: Exception) -> None:
				super().__init__()
				self.error = error

			def read(self, *_: object) -> bytes:
				raise self.error

		broken = (socket.timeout("timed out"), http.client.IncompleteRead(b"by"), ConnectionResetError("reset"))
		replies = [*map(Broken, broken), io.BytesIO(b"bytes")]
		said: list[str] = []
		body = download(
			"https://x/a", wait=lambda _: None, opener=lambda url, timeout: replies.pop(0), say=said.append
		)
		self.assertEqual(body, b"bytes")
		self.assertEqual(len(said), 3)
		self.assertIn("timed out", said[0])

	def test_a_4xx_is_final(self) -> None:
		opener, calls = self.answers(self.gateway(404))
		with self.assertRaises(urllib.error.HTTPError):
			download("https://x/a", wait=lambda _: None, opener=opener)
		self.assertEqual(len(calls), 1)

	def test_a_server_out_of_reach_has_its_mirror_asked_in_turn(self) -> None:
		here, there = "https://ftp.gnu.org/gnu/a/a.tar.gz", "https://ftpmirror.gnu.org/gnu/a/a.tar.gz"
		unreachable = urllib.error.URLError("Network is unreachable")
		opener, calls = self.answers(unreachable, self.gateway(404), unreachable, b"bytes")
		body = download(here, wait=lambda _: None, opener=opener, say=lambda _: None)
		self.assertEqual(body, b"bytes")
		self.assertEqual(calls, [here, there, here, there])

	def test_a_proxys_refusal_is_final(self) -> None:
		opener, calls = self.answers(urllib.error.URLError(OSError("Tunnel connection failed: 403 Forbidden")))
		with self.assertRaises(urllib.error.URLError):
			download("https://ftp.gnu.org/gnu/a/a.tar.gz", wait=lambda _: None, opener=opener)
		self.assertEqual(len(calls), 1)

	def test_it_gives_up_after_six(self) -> None:
		opener, calls = self.answers(*[self.gateway()] * 6)
		with self.assertRaises(urllib.error.HTTPError):
			download("https://x/a", wait=lambda _: None, opener=opener, say=lambda _: None)
		self.assertEqual(len(calls), 6)


class Fetch(unittest.TestCase):
	def setUp(self) -> None:
		self.cache = Path(tempfile.mkdtemp(prefix="sources-test-"))
		self.source = Source("a", "1", "https://x/a-1.tar.gz", hashlib.sha256(b"right").hexdigest(), "LICENCE")

	def test_a_file_that_is_not_its_pin_is_deleted_and_refused(self) -> None:
		with mock.patch.object(build_sources, "download", return_value=b"wrong"):
			with self.assertRaisesRegex(SystemExit, "is not what it is pinned to be"):
				fetch(self.source, self.cache, lambda _: None)
		self.assertEqual(list(self.cache.iterdir()), [])

	def test_a_file_that_is_there_is_checked_and_not_downloaded(self) -> None:
		(self.cache / self.source.archive).write_bytes(b"right")
		with mock.patch.object(build_sources, "download", side_effect=AssertionError):
			self.assertEqual(fetch(self.source, self.cache).read_bytes(), b"right")
		(self.cache / self.source.archive).write_bytes(b"wrong")
		with self.assertRaises(SystemExit):
			fetch(self.source, self.cache)


class FetchAll(unittest.TestCase):
	"""bash's 21 files come from one server: several at once, each held to its own pin."""

	def setUp(self) -> None:
		self.cache = Path(tempfile.mkdtemp(prefix="sources-test-"))
		self.sources = [
			Source("a", str(n), f"https://x/a-{n}.tar.gz", hashlib.sha256(b"%d" % n).hexdigest(), "LICENCE")
			for n in range(DOWNLOADS_AT_ONCE)
		]

	def test_they_are_asked_for_at_once_and_handed_on_in_order(self) -> None:
		# Each waits for all the others to have been asked for.
		together = threading.Barrier(DOWNLOADS_AT_ONCE, timeout=20)

		def download(url: str, say: object) -> bytes:
			together.wait()
			return url.rsplit("-", 1)[1].split(".")[0].encode()

		with mock.patch.object(build_sources, "download", download):
			paths = fetch_all(self.sources, self.cache, lambda _: None)
		self.assertEqual([path.name for path in paths], [source.archive for source in self.sources])
		self.assertEqual(sorted(path.name for path in self.cache.iterdir()), sorted(path.name for path in paths))

	def test_one_that_is_not_its_pin_ends_it(self) -> None:
		with mock.patch.object(build_sources, "download", return_value=b"3"):
			with self.assertRaisesRegex(SystemExit, "is not what it is pinned to be"):
				fetch_all(self.sources, self.cache, lambda _: None)
		self.assertLessEqual({path.name for path in self.cache.iterdir()}, {self.sources[3].archive})


if __name__ == "__main__":
	unittest.main()
