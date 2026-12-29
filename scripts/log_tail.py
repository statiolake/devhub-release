"""The end of a log, to print where the failure it is of is reported."""

from __future__ import annotations

from pathlib import Path


def log_tail(log: Path, lines: int = 40) -> str:
	"""The last lines of `log`, indented; one that cannot be read says why."""
	try:
		text = log.read_text(errors="replace").splitlines()[-lines:]
	except OSError as error:
		return f"    (its log cannot be read: {error})"
	return "\n".join(f"    {line}" for line in text)
