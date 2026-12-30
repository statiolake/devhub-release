#!/usr/bin/env python3
"""The reaper of scripts/test-local.sh."""

from __future__ import annotations

import re
import subprocess
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from owned_process import KIT, running  # noqa: E402

SCRIPT = Path(__file__).resolve().parent / "test-local.sh"


def reaper() -> str:
	text = SCRIPT.read_text()
	match = re.search(r"^REAPER='\n(.*?)^'$", text, re.S | re.M)
	assert match, "no REAPER in test-local.sh"
	return match.group(1)


@unittest.skipUnless(sys.platform.startswith("linux"), "the reaper is Linux's")
class ReaperTest(unittest.TestCase):
	def run_reaped(self, script: str) -> subprocess.CompletedProcess[str]:
		return subprocess.run(
			[sys.executable, "-c", reaper(), str(KIT), "/bin/sh", "-c", script],
			capture_output=True,
			text=True,
			timeout=60,
		)

	def test_a_command_that_ends_everything_passes_with_its_status(self) -> None:
		done = self.run_reaped("sleep 0.2 & wait; exit 3")
		self.assertEqual(done.returncode, 3)
		self.assertEqual(done.stderr, "")

	def test_what_a_command_leaves_running_fails_it_and_is_killed(self) -> None:
		# Its own session, as an Agent's host or a tmux server is: nothing
		# that ends the command's group reaches it.
		done = self.run_reaped("setsid sleep 300 & echo $!")
		self.assertNotEqual(done.returncode, 0)
		left = int(done.stdout.split()[0])
		self.assertIn("left 1 process(es) running", done.stderr)
		self.assertIn("sleep 300", done.stderr)
		self.assertFalse(running(left))

	def test_a_process_that_ends_within_the_grace_is_no_leak(self) -> None:
		start = time.monotonic()
		done = self.run_reaped("(sleep 1) & exit 0")
		self.assertEqual(done.returncode, 0, done.stderr)
		self.assertLess(time.monotonic() - start, 5)


if __name__ == "__main__":
	unittest.main()
