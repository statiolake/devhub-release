#!/usr/bin/env python3
"""The pinned upstream files DevHub's tools are built from: what one is, and fetching it.

Each tool's build script (`build_tmux.py`, `build_bash.py`,
`build_openssh.py`) states its files as `Source`s (and bash its `Patch`es).
`build_tools.py` fetches them for a build, and `third_party.py` for the
source a release attaches. How a file is fetched, and from where, is no part
of a tool's key (`build_recipe.py`): only its sha256 is, and `fetch` hands on
nothing else.
"""

from __future__ import annotations

import hashlib
import http.client
import time
import urllib.error
import urllib.request
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


class Pinned(Protocol):
	"""Anything fetched by `fetch`: a file name, where it comes from, and its digest.

	A `Source` is one; so is one of bash's upstream patches (`build_bash.py`),
	which is a file to apply rather than a tree to build.
	"""

	@property
	def archive(self) -> str: ...

	@property
	def url(self) -> str: ...

	@property
	def sha256(self) -> str: ...


@dataclass(frozen=True)
class Source:
	"""One pinned upstream tarball.

	`sha256` is not a convenience. A tool's build downloads archives over the
	network and links their contents into a binary that DevHub then installs on
	other people's machines; a pin without a checksum is a promise that whoever
	serves the file today serves the same bytes as yesterday, and there is no
	reason to make that promise for anyone.
	"""

	name: str
	version: str
	url: str
	sha256: str
	# The upstream file that states the licence, relative to the unpacked
	# directory. It is shipped in the tarball because the binary contains their
	# code — tmux and libevent are ISC/BSD, ncurses is MIT-like, and all three
	# ask for the notice to travel with a redistribution.
	license_file: str

	@property
	def archive(self) -> str:
		return self.url.rsplit("/", 1)[-1]

	@property
	def unpacked(self) -> str:
		"""The single directory inside the archive, which every one of these names after itself."""
		return self.archive.removesuffix(".tar.gz")

	@property
	def label(self) -> str:
		"""What a build's log calls it."""
		return f"{self.name} {self.version}"


def pins(sources: Iterable[Pinned]) -> dict[str, str]:
	"""What a recipe says of its files: each one's name and sha256, and not where it comes from."""
	return {source.archive: source.sha256 for source in sources}


DOWNLOAD_ATTEMPTS = 6

# How long a server may say nothing, while connecting or in the middle of a
# file, before it counts as one that could not answer. Without it a connection
# that goes quiet holds the build for ever.
SILENCE_SECONDS = 60

# How many files are asked for at once. bash is 21 of them (its release and one
# per patch), from one server: enough that their round trips are not one after
# another, few enough to be a polite client of it.
DOWNLOADS_AT_ONCE = 6


# Where the same files are served by others: GNU's own redirector to the mirrors
# of its server.
MIRRORS = {"https://ftp.gnu.org/gnu/": "https://ftpmirror.gnu.org/gnu/"}


def addresses(url: str) -> list[str]:
	"""Where the file at `url` is: there first, then at the mirrors of its server."""
	return [url, *(there + url.removeprefix(here) for here, there in MIRRORS.items() if url.startswith(here))]


def download(url: str, wait=time.sleep, opener=urllib.request.urlopen, say=print) -> bytes:
	"""The body of `url`, asked again when the server could not answer now.

	ftp.gnu.org and GitHub's release downloads answer 502, 503 or 504 now and
	then; one such answer failed a CI job that builds these from source. A
	5xx, a network error, a body that ends early or `SILENCE_SECONDS` of
	nothing is asked again, five times more, twice as late each time: about a
	minute of waiting in all, as one spell of 504s outlasted 14 s.
	Where the server has a mirror (`MIRRORS`) it is asked every other time, as
	a server can be out of reach for longer than that; what a mirror does not
	have is asked of the server again. Any other answer is final, and so is a
	proxy's refusal to connect: no other address is tried past it. `fetch` checks what comes back against its
	pin, so asking again can never hand on different bytes.
	"""
	asked = addresses(url)
	for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
		at = asked[(attempt - 1) % len(asked)]
		try:
			with opener(at, timeout=SILENCE_SECONDS) as response:
				return response.read()
		except urllib.error.HTTPError as error:
			if (error.code < 500 and at == url) or attempt == DOWNLOAD_ATTEMPTS:
				raise
			said = f"answered {error.code}"
		# A URLError is an OSError, and so is a timeout or a reset while reading.
		except (OSError, http.client.HTTPException) as error:
			if attempt == DOWNLOAD_ATTEMPTS or "Tunnel connection failed: 4" in str(error):
				raise
			said = f"could not be read ({getattr(error, 'reason', None) or error or type(error).__name__})"
		say(f"  {at} {said}; asking again")
		wait(2 * 2 ** (attempt - 1))
	raise AssertionError("unreachable")


def fetch(source: Pinned, cache: Path, say=print) -> Path:
	"""Download one pinned archive, or reuse the one already verified.

	A cached file is checksummed again rather than trusted for being present:
	the cache is a directory on a build machine, and the pin is the only thing
	that says what these bytes are.
	"""
	cache.mkdir(parents=True, exist_ok=True)
	archive = cache / source.archive
	if not archive.exists():
		say(f"  downloading {source.archive}")
		# Whole or not there: an interrupted write is not taken for the file.
		part = archive.with_name(f"{archive.name}.part")
		part.write_bytes(download(source.url, say=say))
		part.replace(archive)

	digest = hashlib.sha256(archive.read_bytes()).hexdigest()
	if digest != source.sha256:
		archive.unlink()
		raise SystemExit(
			f"{source.archive} is not what it is pinned to be:\n"
			f"  expected {source.sha256}\n"
			f"  got      {digest}\n"
			"The file has been deleted. Either upstream replaced a published "
			"release, or the download was tampered with; find out which before "
			"changing the pin."
		)
	return archive


def fetch_all(sources: Iterable[Pinned], cache: Path, say=print) -> list[Path]:
	"""`fetch` for every one of `sources`, `DOWNLOADS_AT_ONCE` at a time; the first failure is raised."""
	with ThreadPoolExecutor(max_workers=DOWNLOADS_AT_ONCE) as pool:
		return list(pool.map(lambda source: fetch(source, cache, say), sources))
