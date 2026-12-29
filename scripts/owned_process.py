"""What a script starts, signalled only while it is still that process.

The one mechanism is `apps/desktop/src/main/ownedProcess.testKit.ts`; this
is its command line, for the Python scripts and their tests. A process group
is named by its id and a time it was known to be ours (`own_group`, taken at
once after the start, while its leader's pid is still held for us), and
`signal_group` signals it only while a member that started by then is still
there: a group id the kernel has given to another session since is left
alone, and the refusal goes to the kill log (`DEVHUB_KILL_LOG`).

A leader's pid stays held for us until we reap it, and a group id while
any member is left. So a script holds what it started as a `Session`, which
takes the group's token again before every look that may reap the leader:
the token is always from a moment the group was certainly ours, and the
members it had then name it at the end, whatever of it is left.
"""

from __future__ import annotations

import subprocess
import time
from pathlib import Path

KIT = Path(__file__).resolve().parent.parent / "apps" / "desktop" / "src" / "main" / "ownedProcess.testKit.ts"


def kit(*args: object, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
	return subprocess.run(["node", str(KIT), *map(str, args)], env=env, capture_output=True, text=True)


def running(pid: int) -> bool:
	"""Alive and not a zombie (a container's PID 1 need not reap). Linux."""
	try:
		stat = Path(f"/proc/{pid}/stat").read_text()
	except OSError:
		return False
	return stat[stat.rindex(")") + 2] != "Z"


def own_group(pid: int) -> str:
	"""The group `pid` leads, ours as of now: call it before anything reaps `pid`."""
	done = kit("group", pid)
	if done.returncode != 0:
		raise RuntimeError(f"ownedProcess.testKit.ts group {pid}: {done.stderr.strip()}")
	return done.stdout.strip()


def signal_group(group: str, signal: str) -> bool:
	"""`signal` (a name: KILL, TERM, ...) to `group`, if it is still ours; whether it was sent."""
	return kit("signal-group", signal, group).returncode == 0



class Session:
	"""A process started in a session of its own, and that session."""

	def __init__(self, process: subprocess.Popen) -> None:
		self.process = process
		self.group = own_group(process.pid)

	def exit_status(self, timeout: float) -> int | None:
		"""The leader's exit status (a negative one the signal that ended it),
		once it has exited within `timeout` seconds; None while it runs."""
		deadline = time.monotonic() + timeout
		while self.process.returncode is None:
			self.group = own_group(self.process.pid)  # not reaped yet: still ours
			if self.process.poll() is not None or time.monotonic() >= deadline:
				break
			time.sleep(0.05)
		return self.process.returncode

	def end(self, timeout: float | None = None) -> None:
		"""SIGKILL to whatever of the session is left, and the leader reaped."""
		signal_group(self.group, "KILL")
		self.process.wait(timeout)
