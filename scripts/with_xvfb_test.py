#!/usr/bin/env python3
"""scripts/with-xvfb.sh: the display goes with the run, and no descriptor
of the caller's (a lock's, say) reaches the Xvfb or the command.

An Xvfb left behind by a killed `xvfb-run` kept the `flock` descriptor of
the run that started it, and every later run waiting on that lock waited
for good.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from owned_process import Session  # noqa: E402

SCRIPTS = Path(__file__).resolve().parent
HELPER = SCRIPTS / "with-xvfb.sh"


def children(parent: int, name: str) -> list[int]:
	found = []
	for entry in Path("/proc").iterdir():
		if not entry.name.isdigit():
			continue
		try:
			stat = (entry / "stat").read_text()
		except OSError:
			continue
		comm = stat[stat.index("(") + 1 : stat.rindex(")")]
		ppid = int(stat[stat.rindex(")") + 2 :].split()[1])
		if ppid == parent and comm == name:
			found.append(int(entry.name))
	return found


def running(pid: int) -> bool:
	"""Alive and not a zombie (a container's PID 1 need not reap)."""
	try:
		stat = Path(f"/proc/{pid}/stat").read_text()
	except OSError:
		return False
	return stat[stat.rindex(")") + 2] != "Z"


def gone_within(pid: int, seconds: float) -> bool:
	deadline = time.monotonic() + seconds
	while time.monotonic() < deadline:
		if not running(pid):
			return True
		time.sleep(0.05)
	return not running(pid)


@unittest.skipUnless(
	sys.platform.startswith("linux") and shutil.which("Xvfb") and shutil.which("setpriv"),
	"Linux with Xvfb and setpriv",
)
class WithXvfb(unittest.TestCase):
	def setUp(self) -> None:
		self.dir = Path(tempfile.mkdtemp(prefix="with-xvfb-test-"))
		self.addCleanup(shutil.rmtree, self.dir, True)

	def start(self, script: str, **kwargs) -> Session:
		"""The helper around `sh -c script`, in a session of its own (so
		whatever it leaves can be cleaned up), once its command has begun:
		the command writes its parent's pid (the helper's) to `parent`."""
		process = subprocess.Popen(
			[str(HELPER), "sh", "-c", f'echo "$PPID" >"{self.dir}/parent"; {script}'],
			start_new_session=True,
			stdout=subprocess.PIPE,
			stderr=subprocess.STDOUT,
			**kwargs,
		)
		session = Session(process)
		self.addCleanup(self.end, session)
		return session

	def end(self, session: Session) -> None:
		session.end()
		if session.process.stdout is not None:
			session.process.stdout.close()

	def xvfb_of(self, session: Session) -> int:
		deadline = time.monotonic() + 30
		while time.monotonic() < deadline:
			parent = self.dir / "parent"
			if parent.exists() and parent.read_text().strip():
				found = children(session.process.pid, "Xvfb")
				self.assertEqual(len(found), 1, found)
				return found[0]
			self.assertIsNone(session.exit_status(0), "the helper ended before its command began")
			time.sleep(0.05)
		self.fail("the command did not begin")

	def test_the_command_runs_on_the_display_and_its_status_is_the_helpers(self) -> None:
		session = self.start(f'echo "$DISPLAY" >"{self.dir}/display"; until [ -f "{self.dir}/go" ]; do sleep 0.05; done; exit 3')
		xvfb = self.xvfb_of(session)
		display = (self.dir / "display").read_text().strip()
		self.assertRegex(display, r"^:\d+$")
		self.assertTrue(Path(f"/tmp/.X11-unix/X{display[1:]}").exists())
		(self.dir / "go").touch()
		self.assertEqual(session.exit_status(30), 3)
		self.assertTrue(gone_within(xvfb, 5), "Xvfb outlived a command that failed")

	def test_a_display_it_cannot_tell_to_end_does_not_hold_it(self) -> None:
		"""The command's exit ends the helper, with its status, even when Xvfb
		cannot be told to end: a pid file the kit will not take as Xvfb's (here
		dated before Xvfb began, as a pid given to another process would be).
		Waiting for an Xvfb nobody signalled held a run, and the lock it held,
		for good; its parent-death signal takes it down instead."""
		scratch = self.dir / "tmp"
		scratch.mkdir()
		session = self.start(
			f'until [ -f "{self.dir}/go" ]; do sleep 0.05; done; exit 3',
			env={**os.environ, "TMPDIR": str(scratch)},
		)
		xvfb = self.xvfb_of(session)
		[pid_file] = scratch.glob("with-xvfb-*/xvfb.pid")
		os.utime(pid_file, (time.time() - 60, time.time() - 60))
		(self.dir / "go").touch()
		self.assertEqual(session.exit_status(30), 3, "the helper did not end with its command")
		self.assertTrue(gone_within(xvfb, 5), "Xvfb outlived the helper")

	def test_sigterm_reaches_the_command_and_takes_the_display_down(self) -> None:
		session = self.start(f'trap \'echo told >"{self.dir}/told"; exit 0\' TERM; while :; do sleep 0.05; done')
		xvfb = self.xvfb_of(session)
		session.process.send_signal(signal.SIGTERM)
		self.assertIsNotNone(session.exit_status(30))
		self.assertTrue((self.dir / "told").exists(), "the command was not told")
		self.assertTrue(gone_within(xvfb, 5), "Xvfb outlived a SIGTERM to the helper")

	def test_killing_the_helper_outright_takes_the_display_down(self) -> None:
		session = self.start("exec sleep 60")
		xvfb = self.xvfb_of(session)
		session.process.kill()
		self.assertIsNotNone(session.exit_status(30))
		self.assertTrue(gone_within(xvfb, 5), "Xvfb outlived a SIGKILL to the helper")

	def test_no_descriptor_of_the_callers_reaches_the_display_or_the_command(self) -> None:
		lock = open(self.dir / "lock", "w")
		self.addCleanup(lock.close)
		fd = lock.fileno()
		session = self.start(
			f'if [ -e /proc/self/fd/{fd} ] || [ -e /proc/$$/fd/{fd} ]; then echo held >"{self.dir}/held"; fi; exec sleep 60',
			pass_fds=(fd,),
		)
		xvfb = self.xvfb_of(session)
		held = [
			link
			for link in Path(f"/proc/{xvfb}/fd").iterdir()
			if os.readlink(link) == str(self.dir / "lock")
		]
		self.assertEqual(held, [], "Xvfb holds the caller's descriptor")
		self.assertFalse((self.dir / "held").exists(), "the command holds the caller's descriptor")


class TestLocal(unittest.TestCase):
	def test_every_display_is_the_helpers(self) -> None:
		"""test-local.sh starts no display but through with-xvfb.sh."""
		text = (SCRIPTS / "test-local.sh").read_text()
		calls = [line for line in text.splitlines() if "xvfb-run" in line and not line.lstrip().startswith("#")]
		self.assertEqual(calls, [])
		self.assertIn("with-xvfb.sh", text)

	def test_nothing_runs_xvfb_run(self) -> None:
		"""No code, script or recipe in the tree starts xvfb-run.

		The Xvfb a SIGTERM'd or SIGKILL'd xvfb-run leaves behind keeps every
		descriptor it was given: a layout test killed at its timeout, or a
		simulation started from a recipe under `flock`, held the lock of every
		run waiting on it. Mentions in prose (what something ran under) are
		not starts.
		"""
		root = SCRIPTS.parent
		tracked = subprocess.run(
			["git", "-c", "safe.directory=*", "ls-files", "-z"], cwd=root, capture_output=True, check=True
		).stdout.decode().split("\0")
		start = re.compile(r"xvfb-run\s+-|command -v xvfb-run|[\"']xvfb-run[\"']")
		found = [
			f"{name}:{number}: {line.strip()}"
			for name in tracked
			if name not in ("", "scripts/with_xvfb_test.py", "scripts/with-xvfb.sh") and (root / name).is_file()
			for number, line in enumerate(
				(root / name).read_text(errors="replace").splitlines(), 1
			)
			if start.search(line)
		]
		self.assertEqual(found, [])


if __name__ == "__main__":
	unittest.main()
