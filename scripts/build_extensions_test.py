"""apps/desktop/scripts/build-extensions.mjs: bundled extensions fetched by pin, with a fake gh."""

import hashlib
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "apps/desktop/scripts/build-extensions.mjs"
ASSET = b"an extension asset"


@unittest.skipIf(shutil.which("node") is None, "no node")
class BuildExtensionsTest(unittest.TestCase):
	def setUp(self) -> None:
		self.dir = Path(tempfile.mkdtemp())
		self.addCleanup(shutil.rmtree, self.dir, True)
		# A gh that writes ASSET for any `release download`, and logs every call.
		self.gh = self.dir / "gh"
		self.gh.write_text(
			'#!/bin/sh\necho "$@" >> "$0.calls"\n'
			'while [ $# -gt 0 ]; do [ "$1" = --dir ] && dir=$2; shift; done\n'
			f"printf '%s' '{ASSET.decode()}' > \"$dir/devhub-extension.tgz\"\n"
		)
		self.gh.chmod(0o755)

	def run_script(self, entries: list[dict], *extra: str) -> subprocess.CompletedProcess:
		bundled = self.dir / "bundled.json"
		bundled.write_text(json.dumps({"extensions": entries}))
		return subprocess.run(
			["node", str(SCRIPT), "--bundled", str(bundled), "--out", str(self.dir / "out"),
			 "--cache", str(self.dir / "cache"), "--gh", str(self.gh), *extra],
			capture_output=True, text=True,
		)

	def calls(self) -> list[str]:
		log = Path(f"{self.gh}.calls")
		return log.read_text().splitlines() if log.exists() else []

	def test_an_empty_list_calls_no_gh(self) -> None:
		result = self.run_script([])
		self.assertEqual(result.returncode, 0, result.stderr)
		self.assertEqual(self.calls(), [])
		self.assertEqual(json.loads((self.dir / "out/manifest.json").read_text()), {"extensions": []})

	def test_fetches_a_pinned_release_and_caches_it(self) -> None:
		digest = hashlib.sha256(ASSET).hexdigest()
		pin = {"repository": "statiolake/review-relay", "tag": "v1.0.0", "sha256": digest}
		self.assertEqual(self.run_script([pin]).returncode, 0)
		self.assertEqual((self.dir / f"out/{digest}.tgz").read_bytes(), ASSET)
		self.assertEqual(len(self.calls()), 1)
		self.assertIn("release download v1.0.0 -R statiolake/review-relay", self.calls()[0])
		self.assertEqual(self.run_script([pin]).returncode, 0)
		self.assertEqual(len(self.calls()), 1, "a warm cache needs no gh")

	def test_a_wrong_digest_ends_the_build(self) -> None:
		pin = {"repository": "a/b", "tag": "v1", "sha256": "0" * 64}
		result = self.run_script([pin])
		self.assertNotEqual(result.returncode, 0)
		self.assertIn("pins " + "0" * 64, result.stderr)
		self.assertFalse((self.dir / "out/manifest.json").exists())

	def test_review_takes_a_local_build_and_says_so(self) -> None:
		local = self.dir / "local"
		local.mkdir()
		(local / "devhub-extension.tgz").write_bytes(b"local build")
		pin = {"repository": "statiolake/review-relay", "tag": "v1.0.0", "sha256": "0" * 64}
		result = self.run_script([pin], "--review", str(local))
		self.assertEqual(result.returncode, 0, result.stderr)
		manifest = json.loads((self.dir / "out/manifest.json").read_text())
		self.assertEqual(manifest["localReview"], str(local))
		self.assertEqual(manifest["extensions"][0]["sha256"], hashlib.sha256(b"local build").hexdigest())
		self.assertEqual(self.calls(), [])


if __name__ == "__main__":
	unittest.main()
