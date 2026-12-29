"""A folder a script makes from nothing each time, at a path it is given."""

from __future__ import annotations

import shutil
from pathlib import Path

# Finder's own, in any folder it showed.
UNASKED = frozenset({".DS_Store"})


def emptied(folder: Path, makes: frozenset[str]) -> None:
	"""`folder`, there and empty. What was in it goes only when all of it has
	the name of something the script `makes` there: the path is typed, and one
	that names a folder of the person's is refused with nothing removed."""
	others = sorted(
		entry.name for entry in (folder.iterdir() if folder.exists() else ()) if entry.name not in makes | UNASKED
	)
	if others:
		raise SystemExit(
			f"{folder} holds what this script did not make ({', '.join(others[:5])}), so it was not emptied. "
			"Name a folder that is not there yet, or an empty one."
		)
	if folder.exists():
		shutil.rmtree(folder)
	folder.mkdir(parents=True)
