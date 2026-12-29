#!/usr/bin/env python3
"""What a script may remove at a path it was given.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from made_folder import emptied

MAKES = frozenset({"out", "package.json"})


class Emptied(unittest.TestCase):
	def test_only_a_folder_of_its_own_making_is_emptied(self) -> None:
		with tempfile.TemporaryDirectory() as scratch:
			folder = Path(scratch) / "layout"
			emptied(folder, MAKES)
			(folder / "out").mkdir()
			(folder / "out" / "main.js").write_text("")
			emptied(folder, MAKES)
			self.assertEqual(list(folder.iterdir()), [])
			(folder / "out").mkdir()
			(folder / "src").mkdir()
			with self.assertRaisesRegex(SystemExit, "src"):
				emptied(folder, MAKES)
			self.assertEqual(sorted(one.name for one in folder.iterdir()), ["out", "src"])


if __name__ == "__main__":
	unittest.main()
