"""What a script starts, signalled only while it is still that process: the
command line of `apps/desktop/src/main/ownedProcess.testKit.ts`, which owns
the mechanism, for the Python scripts and their tests.
"""

from __future__ import annotations

import subprocess
import time
from pathlib import Path

from product_metadata import DESKTOP_DIR

KIT = DESKTOP_DIR / "src" / "main" / "ownedProcess.testKit.ts"


def kit(*args: object, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
	return subprocess.run(["node", str(KIT), *map(str, args)], env=env, capture_output=True, text=True)


def running(pid: int) -> bool:
	"""Alive and not a zombie: a container's PID 1 need not reap. Linux."""
	try:
		stat = Path(f"/proc/{pid}/stat").read_text()
	except OSError:
		return False
	return stat[stat.rindex(")") + 2] != "Z"


def own_group(pid: int) -> str:
	"""The group `pid` leads, named by its id and now, a time it is known to be ours:
	call it before anything reaps `pid`."""
	done = kit("group", pid)
	if done.returncode != 0:
		raise RuntimeError(f"ownedProcess.testKit.ts group {pid}: {done.stderr.strip()}")
	return done.stdout.strip()


def signal_group(group: str, signal: str) -> bool:
	"""`signal` is a name: KILL, TERM, ... Whether it was sent: only if the group is still ours."""
	return kit("signal-group", signal, group).returncode == 0


class Session:
	"""A process started in a session of its own, and that session.

	A leader's pid stays held for us until we reap it, and a group id while any
	member is left. So the group's token is taken again before every look that may
	reap the leader: it is always from a moment the group was certainly ours, and
	the members it had then name it at the end, whatever of it is left."""

	def __init__(self, process: subprocess.Popen) -> None:
		self.process = process
		self.group = own_group(process.pid)

	def exit_status(self, timeout: float) -> int | None:
		"""Negative for the signal that ended the leader; None while it runs."""
		deadline = time.monotonic() + timeout
		while self.process.returncode is None:
			self.group = own_group(self.process.pid)  # not reaped yet: still ours
			if self.process.poll() is not None or time.monotonic() >= deadline:
				break
			time.sleep(0.05)
		return self.process.returncode

	def end(self, timeout: float | None = None) -> None:
		signal_group(self.group, "KILL")
		self.process.wait(timeout)
