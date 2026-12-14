"""A process a test started is signalled only while it is still that process.

`apps/desktop/src/main/ownedProcess.testKit.ts` names what a test or a
script started by its pid and its start time, and a process group by its id
and a time it was known to be ours, so that a pid the kernel has given to
another process since is never signalled. These tests make the kernel do
exactly that: in a pid namespace of their own, a group a test started ends,
is reaped, and its pid is given at once (`ns_last_pid`) to an unrelated
process in a session of its own. The watcher left beside the group, and the
teardown's signal to it, must leave that process alone.

Linux only: the namespace is how the reuse is made certain rather than hoped
for. They run unprivileged where user namespaces are allowed, and through
`sudo -n` where they are not (a CI runner's AppArmor); with neither, they
fail and say so.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KIT = ROOT / "apps" / "desktop" / "src" / "main" / "ownedProcess.testKit.ts"

# Run as pid 1 of a namespace of its own, with its own /proc. argv: the kit,
# the kill log, and how the group is ended: "watch" (the watcher, its owner
# gone) or "teardown" (the signal a test's teardown sends).
SCENARIO = r"""
import os, subprocess, sys, time
kit, log, how = sys.argv[1], sys.argv[2], sys.argv[3]
env = {**os.environ, "DEVHUB_KILL_LOG": log}

def kit_says(*args):
	return subprocess.run(["node", kit, *map(str, args)], env=env, capture_output=True, text=True, check=True).stdout.strip()

def session(*argv):
	return subprocess.Popen(list(argv), start_new_session=True)

owner = session("/bin/sleep", "60")
group = session("/bin/sleep", "60")
owner_token = kit_says("identify", owner.pid)
group_token = kit_says("group", group.pid)
leader_token = kit_says("identify", group.pid)
watcher = None
if how == "watch":
	watcher = subprocess.Popen(["node", kit, "watch", owner_token, group_token], env=env)
	time.sleep(1.5)  # watching: a poll or two of the group as it was

# The group ends and is reaped; its pid goes at once to a stranger, which
# leads a session (and so a group) of its own under that same number.
group.kill()
group.wait()
with open("/proc/sys/kernel/ns_last_pid", "w") as last:
	last.write(str(group.pid - 1))
stranger = session("/bin/sleep", "60")
if stranger.pid != group.pid:
	print(f"setup: the stranger got pid {stranger.pid}, not {group.pid}", flush=True)
	sys.exit(3)

if how == "watch":
	owner.kill()
	owner.wait()
	watcher.wait(timeout=10)
else:
	subprocess.run(["node", kit, "signal-group", "KILL", group_token], env=env)
	subprocess.run(["node", kit, "signal", "KILL", leader_token], env=env)

time.sleep(0.3)
alive = stranger.poll() is None
print("stranger alive" if alive else f"stranger killed ({stranger.returncode})", flush=True)
for one in (owner, stranger):
	if one.poll() is None:
		one.kill()
		one.wait()
sys.exit(0 if alive else 1)
"""


def namespace_prefix() -> list[str]:
	"""How to run a command as pid 1 of a pid namespace with its own /proc."""
	unprivileged = ["unshare", "--user", "--map-root-user", "--pid", "--fork", "--mount", "--mount-proc"]
	if subprocess.run([*unprivileged, "true"], capture_output=True).returncode == 0:
		return unprivileged
	privileged = ["sudo", "-n", "--preserve-env=PATH", "unshare", "--pid", "--fork", "--mount", "--mount-proc"]
	if shutil.which("sudo") and subprocess.run([*privileged, "true"], capture_output=True).returncode == 0:
		return privileged
	raise AssertionError(
		"cannot make a pid namespace here (unshare as this user, or through sudo -n), so the pid reuse these tests need cannot be made"
	)


@unittest.skipUnless(sys.platform == "linux", "a pid namespace is Linux's")
class APidGivenToAnotherProcess(unittest.TestCase):
	def run_scenario(self, how: str) -> tuple[subprocess.CompletedProcess, str]:
		with tempfile.TemporaryDirectory() as scratch:
			log = Path(scratch) / "kills.log"
			log.touch()
			os.chmod(scratch, 0o777)
			os.chmod(log, 0o666)
			result = subprocess.run(
				[*namespace_prefix(), sys.executable, "-I", "-c", SCENARIO, str(KIT), str(log), how],
				capture_output=True,
				text=True,
				timeout=60,
			)
			return result, log.read_text()

	def test_the_watcher_of_a_group_leaves_the_process_its_id_went_to(self) -> None:
		result, log = self.run_scenario("watch")
		self.assertNotEqual(result.returncode, 3, result.stdout + result.stderr)
		self.assertEqual(result.returncode, 0, f"{result.stdout}{result.stderr}\nkill log:\n{log}")
		self.assertIn("another group has that id now, not sent", log)

	def test_a_teardown_signal_leaves_the_process_the_pid_went_to(self) -> None:
		result, log = self.run_scenario("teardown")
		self.assertNotEqual(result.returncode, 3, result.stdout + result.stderr)
		self.assertEqual(result.returncode, 0, f"{result.stdout}{result.stderr}\nkill log:\n{log}")
		self.assertIn("another group has that id now, not sent", log)
		self.assertIn("another process has that pid now, not sent", log)


if __name__ == "__main__":
	unittest.main()
