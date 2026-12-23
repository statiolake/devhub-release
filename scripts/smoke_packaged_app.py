#!/usr/bin/env python3
"""Launch DevHub and make it answer on its control socket, then open a folder.

A packaged app can look completely healthy and still be useless: its main
thread parked inside a synchronous macOS call, Electron no longer pumping libuv
behind it, timers and sockets silent, the `devhub` command hanging forever.
Nothing about the bundle's contents says so, so the only way to know is to
start the app and ask it something.

That is what this does: it starts DevHub against throwaway state, sends the
`version` request the `devhub` CLI sends and requires a reply, then opens a
folder the way `devhub <folder>` does — a Workspace, which starts with
nothing — requires that reply too, then opens a file of it the way
`devhub <file>` does — the Workspace has no Agent, so its Editor is shown
in the Workspace's own view — starts its terminal (its tmux session) as
the person does, and requires the app to still be running `--settle`
seconds later.

It also reads a bundle before starting it, for the faults a reply cannot rule
out: a dependency, a native helper or the libghostty wasm missing from
`Resources/app` takes one feature down and leaves the rest of the app
answering. See `check_app_layout`; `exercise_tmux` runs the bundled tmux and
asks it its version. Once the folder is open, `check_tmux_server` asks the tmux server
the app started whether it is that tmux — the executable, not one from the
PATH — and that its panes do not find a DevHub tmux first on theirs.

It also starts the app with `[appearance] mode = "dark"` and a split
`light:…,dark:…` theme, and requires the theme it publishes for its terminals
to be the dark half (`check_appearance`). That is main's `nativeTheme` handling,
which only a real Electron has: once nothing wrote `themeSource`, and a
DevHub told to be dark wore the OS's light theme everywhere. Then the file is
made to say `mode = "light"`: a settings file changed outside DevHub waits for
the person's answer (`docs/decisions/settings-reload.md`), so the app must ask,
and stay dark.

It starts the app under its own profile, `smoke`, and that is not a detail. A
DevHub launched on the *default* profile is the user's DevHub: it reads
`~/.config/devhub`, it attaches to the tmux socket `devhub`, and on startup it
reaps every DevHub-marked Agent session its own state file does not know
about. `smoke` keeps the test off all of it — the profile name derives the tmux
socket (`devhub-smoke`) and the data directories — and `XDG_CONFIG_HOME` and
HOME under the same throwaway directory move the rest. See
apps/desktop/src/model/profile.ts.

    scripts/smoke_packaged_app.py path/to/DevHub.app      a macOS bundle
    scripts/smoke_packaged_app.py --layout DIR            a `Resources/app`
                                                          laid out by
                                                          package-nightly.py
                                                          --layout-only, run by
                                                          npm's Electron (Linux)
    scripts/smoke_packaged_app.py --source                this checkout (dev.sh)

`--electron-arg=--no-sandbox` passes an argument to Electron (`--layout`,
`--source`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from built_app import (  # noqa: E402
	CONTROL_SOCKET_VARIABLE,
	HOST_TOOLS,
	LAUNCH_COMMAND_VARIABLE,
	cli_binary,
	cli_directory,
	host_tools_directory,
	missing_program,
	native_helper,
	ssh_pkcs11_helper,
	tool_directory,
	tool_program,
)
from owned_process import Session  # noqa: E402
from product_metadata import HOST_TARGETS, PRODUCT, TARGETS  # noqa: E402
import third_party  # noqa: E402


def probe(socket_path: Path, deadline: float) -> dict:
	"""Ask the running app for its version, or raise once the deadline passes.

	The socket file appears before the app is listening, and a stalled app lets
	the kernel accept a connection it will never read, so neither the file nor a
	successful `connect` proves anything. Only a reply does. A DevHub still
	starting says first that it holds the request; the reply is the line after.
	"""
	last_error = "the control socket never appeared"
	while time.monotonic() < deadline:
		if not socket_path.exists():
			time.sleep(0.25)
			continue
		remaining = deadline - time.monotonic()
		client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
		client.settimeout(max(remaining, 0.1))
		try:
			client.connect(str(socket_path))
			client.sendall(json.dumps({"kind": "version"}).encode() + b"\n")
			with client.makefile("rb") as lines:
				for line in lines:
					reply = json.loads(line)
					if not reply.get("held"):
						return reply
			raise ConnectionError("the app closed the connection without replying")
		except (OSError, ConnectionError, json.JSONDecodeError) as error:
			last_error = f"{type(error).__name__}: {error}"
			time.sleep(0.25)
		finally:
			client.close()
	raise TimeoutError(last_error)


def outlives(app: Session, settle: float) -> str | None:
	"""None once the app has kept running `settle` seconds; otherwise why not."""
	until = time.monotonic() + settle
	while time.monotonic() < until:
		code = app.exit_status(0)
		if code is not None:
			return f"the app exited after opening the file (exit status {code}; a negative status is the signal that ended it)"
		time.sleep(0.25)
	return None


# Both halves of `[appearance] theme`, named as `model/themes/theme.ts` names
# its built-in themes.
SMOKE_THEME_LIGHT = "DevHub Light"
SMOKE_THEME_DARK = "DevHub Dark"
# The question a settings file changed outside the app is, as its log names it
# (`settingsFilePending`, `apps/desktop/src/main/shell/settingsFilePending.ts`).
SETTINGS_ASKED = "settings_pending"


def config_schema_version(app_dir: Path) -> int:
	"""The `version` a settings file must carry for this build to read it."""
	config = app_dir / "out" / "model" / "configTables" / "index.js"
	match = re.search(r"CONFIG_SCHEMA_VERSION = (\d+)", config.read_text())
	if match is None:
		raise RuntimeError(f"no CONFIG_SCHEMA_VERSION in {config}")
	return int(match.group(1))


def node() -> str:
	found = shutil.which("node")
	if found is None:
		raise RuntimeError("no node on PATH: the smoke test asks DevHub's own scripts through it")
	return found


def places(app_dir: Path, environment: dict[str, str], user_data: Path | None = None) -> dict[str, Path]:
	"""Where an app started under `environment` keeps what it has, by the names
	`out/main/profilePaths.js` prints them by; `user_data` where it is started
	with a `--user-data-dir` of its own."""
	output = subprocess.run(
		[node(), str(app_dir / "out" / "main" / "profilePaths.js"), *([] if user_data is None else [str(user_data)])],
		env=environment,
		check=True,
		capture_output=True,
		text=True,
	).stdout
	return {name: Path(value.strip("'")) for name, _, value in (line.partition("=") for line in output.splitlines())}


def write_appearance(path: Path, schema: int, mode: str) -> None:
	"""Settings that name a different theme for each appearance, in `mode`."""
	path.parent.mkdir(parents=True, exist_ok=True)
	# Written whole and renamed, so the app's watcher never reads half a file.
	partial = path.with_suffix(".partial")
	partial.write_text(
		f"version = {schema}\n\n"
		"[appearance]\n"
		f'mode = "{mode}"\n'
		f'theme = "light:{SMOKE_THEME_LIGHT},dark:{SMOKE_THEME_DARK}"\n'
	)
	partial.replace(path)


def published_theme_name(path: Path) -> str | None:
	try:
		return json.loads(path.read_text()).get("name")
	except (OSError, ValueError, AttributeError):
		return None


def wait_for_theme(path: Path, name: str, deadline: float) -> str | None:
	"""None once the app publishes `name`; otherwise what it published."""
	while True:
		published = published_theme_name(path)
		if published == name:
			return None
		if time.monotonic() >= deadline:
			return f"the app published {published!r} rather than {name!r} ({path})"
		time.sleep(0.25)


def check_appearance(at: dict[str, Path], schema: int, log_path: Path, timeout: float = 20.0) -> str | None:
	"""Dark at startup, as the settings say; and once the file is changed to
	light from outside, the question whether to reload it, and dark still."""
	theme = at["DEVHUB_THEME_FILE"]
	problem = wait_for_theme(theme, SMOKE_THEME_DARK, time.monotonic() + timeout)
	if problem is not None:
		return f'with appearance.mode = "dark", {problem}'
	write_appearance(at["DEVHUB_SETTINGS_FILE"], schema, "light")
	deadline = time.monotonic() + timeout
	while SETTINGS_ASKED not in log_path.read_text(errors="replace"):
		if time.monotonic() >= deadline:
			return 'after the settings file was changed to appearance.mode = "light", the app did not ask whether to reload it'
		time.sleep(0.25)
	published = published_theme_name(theme)
	if published != SMOKE_THEME_DARK:
		return f"the app published {published!r} before the person answered whether to reload the settings"
	return None


def log_tail(log_path: Path, lines: int = 40) -> str:
	try:
		return "\n".join(log_path.read_text(errors="replace").splitlines()[-lines:])
	except OSError:
		return "(no output)"


def check_app_layout(app_dir: Path, platform_name: str) -> list[str]:
	"""Faults in `Resources/app` that a running app would not report.

	`platform_name` is node-pty's prebuild directory: `darwin-arm64`,
	`linux-x64`.
	"""
	faults = []
	manifest = app_dir / "package.json"
	if not manifest.is_file():
		return [f"{manifest} is missing: Electron has nothing to load"]
	main = app_dir / json.loads(manifest.read_text()).get("main", "")
	if not main.is_file():
		faults.append(f"package.json's main, {main}, is missing")
	for required in ("out/vt/ghostty-vt.wasm", "dist/shell/index.html"):
		if not (app_dir / required).is_file():
			faults.append(f"{required} is missing")
	faults.extend(cli_faults(app_dir))
	faults.extend(host_tools_faults(app_dir))
	prebuild = app_dir / "node_modules" / "node-pty" / "prebuilds" / platform_name
	if not (prebuild / "pty.node").is_file():
		faults.append(f"node-pty has no prebuild for {platform_name}: no terminal can start")
	if platform_name.startswith("darwin"):
		helper = prebuild / "spawn-helper"
		if not os.access(helper, os.X_OK):
			faults.append("node-pty's spawn-helper is missing or not executable: no terminal can start")
		faults += missing_program(
			app_dir, native_helper(app_dir, "devhub-input-source"), "a chord cannot switch the input source"
		)
	sdk = app_dir / "node_modules" / "@anthropic-ai"
	if not (sdk / "claude-agent-sdk" / "sdk.mjs").is_file():
		faults.append("the Claude Agent SDK is missing: no Claude Agent can run on the API key")
	if not os.access(sdk / f"claude-agent-sdk-{platform_name}" / "claude", os.X_OK):
		faults.append(
			f"the Claude Agent SDK's Claude Code for {platform_name} is missing or not executable: "
			"no Claude Agent can run on the API key"
		)
	for program, consequence in (
		(tool_program(app_dir, "bash"), "no Claude Agent can start"),
		(tool_program(app_dir, "rg"), "the Editor's search cannot run"),
		(tool_program(app_dir, "tmux"), "no terminal can start"),
		(tool_program(app_dir, "openssh"), "no SSH Workspace can connect"),
		(ssh_pkcs11_helper(app_dir), "a PKCS#11 key would reach the system's helper"),
	):
		faults += missing_program(app_dir, program, consequence)
	terminfo = tool_directory(app_dir, "tmux") / "terminfo"
	if not terminfo.is_dir():
		faults.append(f"{terminfo.relative_to(app_dir)} is missing: the bundled tmux's build is incomplete")
	product_file = app_dir / "product.json"
	product = json.loads(product_file.read_text()) if product_file.is_file() else {}
	if not product.get("commit"):
		faults.append("product.json states no commit: the app cannot say which DevHub it is")
	return faults


def cli_faults(app_dir: Path) -> list[str]:
	"""Every target's `devhub` command (cli/, Go, docs/devhub-cli.md) there,
	executable, and matching SHA256SUMS: this machine's, and the ones a host is
	given from the app (BundledToolDelivery)."""
	builds = cli_directory(app_dir)
	sums_file = builds / "SHA256SUMS"
	if not sums_file.is_file():
		return [f"{sums_file.relative_to(app_dir)} is missing: no host can be given a devhub command"]
	sums = {}
	for line in sums_file.read_text().splitlines():
		digest, _, name = line.partition("  ")
		sums[name] = digest
	faults = []
	for name in TARGETS:
		binary = cli_binary(app_dir, name)
		if not os.access(binary, os.X_OK):
			faults.append(f"{binary.relative_to(app_dir)} is missing or not executable")
		elif sums.get(binary.relative_to(builds).as_posix()) != hashlib.sha256(binary.read_bytes()).hexdigest():
			faults.append(f"{binary.relative_to(app_dir)} does not match SHA256SUMS")
	return faults


# Node is carried per build, each keyed by Node's own name for it: a host
# is given the one its C library runs (`runtime/nodeBuild.ts`).
NODE_BUILDS = tuple(PRODUCT["nodeDownloadUrls"])


def host_tools_faults(app_dir: Path) -> list[str]:
	"""Every host tool for every Linux architecture, matching the manifest.

	What an SSH host is given from inside the app (`fetch-binaries.mjs`,
	`runtime/toolDelivery.ts`): nothing is downloaded at runtime, so a tool
	missing here is a host that cannot have it."""
	root = host_tools_directory(app_dir)
	place = root.relative_to(app_dir)
	manifest_file = root / "manifest.json"
	if not manifest_file.is_file():
		return [f"{place}/manifest.json is missing: no SSH host can be given its tools"]
	tools = json.loads(manifest_file.read_text()).get("tools", {})
	faults = []
	for tool in HOST_TOOLS:
		for platform_name in NODE_BUILDS if tool == "node" else HOST_TARGETS:
			entry = tools.get(tool, {}).get("platforms", {}).get(platform_name)
			if entry is None:
				faults.append(f"{place} has no {tool} for {platform_name}")
				continue
			tarball = root / entry["file"]
			if not tarball.is_file():
				faults.append(f"{place}/{entry['file']} is missing")
			elif hashlib.sha256(tarball.read_bytes()).hexdigest() != entry["sha256"]:
				faults.append(f"{place}/{entry['file']} does not match its manifest")
	return faults


def run_cli(cli: Path, socket_path: Path, args: list[str], cwd: Path, timeout: float) -> subprocess.CompletedProcess:
	"""The packed `devhub`, the way the installed launcher runs it."""
	return subprocess.run(
		[str(cli), *args],
		env={
			"PATH": "/usr/bin:/bin",
			"HOME": str(cwd),
			CONTROL_SOCKET_VARIABLE: str(socket_path),
			LAUNCH_COMMAND_VARIABLE: '["/bin/false"]',
		},
		cwd=cwd,
		capture_output=True,
		text=True,
		timeout=timeout,
	)


# What `check_app_layout` cannot see: whether the packed node-pty loads and
# drives a PTY, and whether the packed wasm instantiates — asked of the app's
# own Electron, run as Node, against the packed tree and nothing else.
EXERCISE = """
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const root = process.argv[2];
const require = createRequire(root + "/out/main/main.js");
const where = require.resolve("node-pty");
if (!where.startsWith(root + "/node_modules/")) throw new Error("node-pty resolved outside the app: " + where);
const { nodePty } = await import(root + "/out/main/terminal/pty.js");
const output = await new Promise((resolve, reject) => {
	const pty = nodePty().spawn("/bin/sh", ["-c", "echo pty-ok"], { cols: 80, rows: 24, env: process.env });
	let seen = "";
	pty.onData((data) => { seen += data; });
	pty.onExit(() => resolve(seen));
	setTimeout(() => reject(new Error("the PTY never exited")), 10000);
});
if (!output.includes("pty-ok")) throw new Error("the PTY printed " + JSON.stringify(output));
const { LibGhosttyVt } = await import(root + "/out/main/ptyHost/vt/libghosttyVt.js");
const vt = await LibGhosttyVt.load(readFileSync(root + "/out/vt/ghostty-vt.wasm"));
console.log("node-pty from " + where.slice(root.length + 1) + " ran a PTY; libghostty-vt " + vt.version + " instantiated");
"""


def exercise_bash(app_dir: Path) -> str | None:
	"""Run the bundled `bash -c` with nothing inherited; None, or what was wrong.

	The shell every Claude Agent runs in (`docs/bundled-binaries.md`): it must
	be the pinned bash, and run from inside the app with no PATH at all."""
	bash = tool_program(app_dir, "bash")
	pinned = json.loads((app_dir / "product.json").read_text()).get("bashVersion")
	try:
		result = subprocess.run(
			[str(bash), "--norc", "--noprofile", "-c", 'printf %s "$BASH_VERSION"'],
			env={},
			stdin=subprocess.DEVNULL,
			capture_output=True,
			text=True,
			timeout=30,
		)
	except (OSError, subprocess.TimeoutExpired) as error:
		return f"the bundled bash did not run: {error}"
	if result.returncode != 0 or not result.stdout.startswith(f"{pinned}("):
		return f"the bundled bash answered {result.stdout!r} (exit {result.returncode}); product.json pins {pinned}"
	print(f"    the bundled bash {result.stdout} ran")
	return None


def exercise_rg(app_dir: Path) -> str | None:
	"""Run the bundled `rg --version`; None, or what was wrong.

	The ripgrep the Editor's search runs (`main/runtime/bundledRg.ts`): the
	pinned release, running from inside the app."""
	pinned = json.loads((app_dir / "product.json").read_text()).get("rgVersion")
	try:
		result = subprocess.run(
			[str(tool_program(app_dir, "rg")), "--version"],
			env={},
			stdin=subprocess.DEVNULL,
			capture_output=True,
			text=True,
			timeout=30,
		)
	except (OSError, subprocess.TimeoutExpired) as error:
		return f"the bundled rg did not run: {error}"
	if result.returncode != 0 or not result.stdout.startswith(f"ripgrep {pinned}"):
		return f"the bundled rg answered {result.stdout.strip() or result.stderr.strip()!r}, and product.json pins ripgrep {pinned}"
	print(f"    the bundled {result.stdout.splitlines()[0]} ran")
	return None


def exercise_ssh(app_dir: Path) -> str | None:
	"""Run the bundled `ssh -V` with nothing inherited; None, or what was wrong.

	The ssh every SSH Workspace runs (`main/runtime/bundledSsh.ts`): the
	pinned OpenSSH, which answers on stderr, running from inside the app."""
	product = json.loads((app_dir / "product.json").read_text())
	pinned = product.get("opensshVersion")
	try:
		result = subprocess.run(
			[str(tool_program(app_dir, "openssh")), "-V"],
			env={},
			stdin=subprocess.DEVNULL,
			capture_output=True,
			text=True,
			timeout=30,
		)
	except (OSError, subprocess.TimeoutExpired) as error:
		return f"the bundled ssh did not run: {error}"
	said = result.stderr.strip().split("\n", 1)[0]
	if result.returncode != 0 or not said.startswith(f"OpenSSH_{pinned},"):
		return f"the bundled ssh answered {said!r} (exit {result.returncode}); product.json pins OpenSSH_{pinned}"
	print(f"    the bundled {said} ran")
	return None


def exercise_tmux(app_dir: Path) -> str | None:
	"""Run the bundled `tmux -V`; None, or what was wrong."""
	pinned = json.loads((app_dir / "product.json").read_text()).get("tmuxVersion")
	try:
		result = subprocess.run(
			[str(tool_program(app_dir, "tmux")), "-V"], capture_output=True, text=True, timeout=30
		)
	except (OSError, subprocess.TimeoutExpired) as error:
		return f"the bundled tmux did not run: {error}"
	if result.returncode != 0 or result.stdout.strip() != f"tmux {pinned}":
		return f"the bundled tmux answered {result.stdout.strip() or result.stderr.strip()!r}, and product.json pins tmux {pinned}"
	print(f"    the bundled {result.stdout.strip()} ran")
	return None


def server_executable(pid: int) -> Path | None:
	"""The program a process runs, as the kernel says (Linux) or `ps` (macOS)."""
	if sys.platform == "linux":
		try:
			return Path(os.readlink(f"/proc/{pid}/exe"))
		except OSError:
			return None
	result = subprocess.run(["ps", "-o", "comm=", "-p", str(pid)], capture_output=True, text=True)
	return Path(result.stdout.strip()) if result.returncode == 0 and result.stdout.strip() else None


def pane_path_problem(path: str) -> str | None:
	"""None when the PATH DevHub gives a pane puts no `tmux` of DevHub's first.

	The tmux server is DevHub's hidden PTY server (docs/decisions/layout.md):
	a pane is not in tmux, and the `tmux` it runs is the person's own. The
	directory DevHub puts in front holds the pane tools (the clipboard tools),
	never a `tmux`; one there is a shim an older DevHub wrote and did not
	remove.
	"""
	first = path.split(":")[0]
	if first == "":
		return None
	shim = Path(first) / "tmux"
	if shim.exists():
		return f"a pane's PATH starts {first}, which holds a DevHub tmux ({shim}): a pane's `tmux` is to be the person's own"
	return None


def check_tmux_server(tmux: Path, socket_name: str, environment: dict[str, str], deadline: float) -> str | None:
	"""The app's tmux server is the bundled tmux, and its panes' `tmux` is not DevHub's.

	Asked of the server on the smoke profile's socket: its version, the
	program its process runs, and the PATH it gives a pane, which puts no
	`tmux` of DevHub's first (`pane_path_problem`).

	The server starts when the Workspace's terminal attaches, which the
	window does after `devhub smoke` has answered: so it is asked once its
	socket is there (by `deadline`, the smoke test's own). The profile's
	socket directory is new and tmux never removes a socket, so a socket
	not there is a server that has not started, and one there that does
	not answer is a server that ended.
	"""
	socket_file = Path(environment["TMUX_TMPDIR"]) / f"tmux-{os.getuid()}" / socket_name
	opened = time.monotonic()
	while not socket_file.exists():
		if time.monotonic() > deadline:
			return f"the app's tmux server never came up: no socket at {socket_file} {time.monotonic() - opened:.1f}s after the Workspace opened"
		time.sleep(0.1)
	waited = time.monotonic() - opened
	asked = subprocess.run(
		[str(tmux), "-L", socket_name, "display-message", "-p", "#{version} #{pid}"],
		env=environment,
		capture_output=True,
		text=True,
		timeout=30,
	)
	if asked.returncode != 0:
		return f"the app's tmux server did not answer on {socket_name}: {asked.stderr.strip()}"
	version, _, pid = asked.stdout.strip().partition(" ")
	program = server_executable(int(pid)) if pid.isdigit() else None
	if program is None or program.resolve() != tmux.resolve():
		return f"the app's tmux server (tmux {version}, pid {pid}) runs {program}, not the bundled {tmux}"
	path = subprocess.run(
		[str(tmux), "-L", socket_name, "show-environment", "-g", "PATH"],
		env=environment,
		capture_output=True,
		text=True,
		timeout=30,
	).stdout.strip()
	problem = pane_path_problem(path.removeprefix("PATH="))
	if problem is not None:
		return problem
	print(f"    the app's tmux server ({waited:.1f}s after the Workspace opened) is the bundled tmux {version}, and a pane's PATH has no DevHub tmux")
	return None


def exercise_app(electron: Path, app_dir: Path) -> str | None:
	"""Run `EXERCISE` in `electron` as Node; None, or what failed."""
	with tempfile.TemporaryDirectory(prefix="devhub-exercise-") as scratch:
		script = Path(scratch) / "exercise.mjs"
		script.write_text(EXERCISE)
		result = subprocess.run(
			[str(electron), str(script), str(app_dir)],
			env={**os.environ, "ELECTRON_RUN_AS_NODE": "1", "NODE_OPTIONS": ""},
			capture_output=True,
			text=True,
			timeout=60,
		)
	if result.returncode != 0:
		return (result.stderr or result.stdout).strip()
	print(f"    {result.stdout.strip()}")
	return None


# The profile this test runs the app under. Anything but the default: see the
# module docstring for what the default profile does to a live DevHub.
SMOKE_PROFILE = "smoke"


def user_data_directory(state: Path) -> Path:
	"""Where the app is told to keep its editor state, and so its control socket."""
	return state / "editor"


def throwaway_state() -> Path:
	"""The run's state directory, new and short.

	Under /tmp rather than `tempfile`'s default: the tmux socket and the
	control socket live inside it, and a socket's path must fit in
	`sun_path` (103 bytes on macOS). tmux makes its socket directory
	canonical first, so on a Mac `$TMPDIR` (/var/folders/…/T, read as
	/private/var/folders/…/T) leaves no room for `tmux/tmux-<uid>/devhub-smoke`.
	"""
	return Path(tempfile.mkdtemp(prefix="devhub-smoke-", dir="/tmp"))


# The harness's answer to what an isolated DevHub is given of this machine.
ISOLATED = Path(__file__).resolve().parent.parent / "apps" / "desktop" / "test" / "harness" / "isolated.mjs"


def isolated_environment(state: Path, base_environment: dict[str, str] | None = None) -> dict[str, str]:
	"""An allowlist of this environment, never a copy, with every place DevHub
	owns moved under `state` and the profile `smoke`."""
	return json.loads(
		subprocess.run(
			[node(), str(ISOLATED), SMOKE_PROFILE, str(state)],
			env=base_environment,
			check=True,
			capture_output=True,
			text=True,
		).stdout
	)


def launch_command(
	executable: Path,
	state: Path,
	base_environment: dict[str, str] | None = None,
) -> tuple[list[str], dict[str, str]]:
	"""How to start the app so that it owns nothing a live DevHub owns.

	Its user-data directory (and the control socket inside it) is named on the
	command line; all else moves by `isolated_environment`. Returned rather
	than passed straight to Popen so a test can assert them all without
	starting Electron.
	"""
	argv = [
		str(executable),
		"--user-data-dir",
		str(user_data_directory(state)),
	]
	return argv, isolated_environment(state, base_environment)


def bundle_launch_command(
	executable: Path,
	state: Path,
	base_environment: dict[str, str] | None = None,
) -> tuple[list[str], dict[str, str]]:
	"""`launch_command` for a Mac's bundle, which keeps HOME: macOS finds the
	login keychain by it (`model/profile.ts`). What DevHub keeps is not there
	all the same: each place it has is moved by name."""
	argv, environment = launch_command(executable, state, base_environment)
	environment["HOME"] = (os.environ if base_environment is None else base_environment)["HOME"]
	return argv, environment


def source_launch_command(
	repo: Path,
	state: Path,
	electron_args: list[str] | None = None,
	base_environment: dict[str, str] | None = None,
) -> tuple[list[str], dict[str, str]]:
	"""How to start a source run so that it owns nothing a live DevHub owns.

	`dev.sh` derives the user-data directory from the profile and HOME, both of
	`isolated_environment`, rather than taking it on the command line.
	"""
	argv = [str(repo / "apps" / "desktop" / "scripts" / "dev.sh"), *(electron_args or [])]
	return argv, isolated_environment(state, base_environment)


def source_electron(repo: Path) -> Path:
	"""npm's Electron, as apps/desktop/scripts/electron-path.sh names it."""
	return Path(
		subprocess.run(
			[str(repo / "apps" / "desktop" / "scripts" / "electron-path.sh")],
			check=True,
			capture_output=True,
			text=True,
		).stdout.strip()
	)


def smoke_source(repo: Path, timeout: float, settle: float, electron_args: list[str]) -> int:
	if not (repo / "apps" / "desktop" / "out" / "main" / "main.js").is_file():
		print("apps/desktop is not built: run 'pnpm --filter @devhub/desktop build'", file=sys.stderr)
		return 1
	state = throwaway_state()
	argv, environment = source_launch_command(repo, state, electron_args)
	for directory in ("HOME", "XDG_CONFIG_HOME", "TMUX_TMPDIR"):
		Path(environment[directory]).mkdir(parents=True, exist_ok=True)
	print(f"    a source run (apps/desktop/scripts/dev.sh) under the {SMOKE_PROFILE} profile")
	cli = cli_binary(repo / "apps" / "desktop", host_platform())
	app_dir = repo / "apps" / "desktop"
	return run_and_probe(cli, argv, environment, state, places(app_dir, environment), timeout, settle, tool_program(app_dir, "tmux"), app_dir)


def host_platform() -> str:
	"""This machine as DevHub names a platform: `darwin-arm64`, `linux-x64`."""
	arch = "arm64" if platform.machine() in ("arm64", "aarch64") else "x64"
	return f"{sys.platform}-{arch}"


def smoke(app: Path, timeout: float, settle: float = 5.0) -> int:
	executable = app / "Contents" / "MacOS" / "DevHub"
	if not executable.is_file():
		print(f"not a DevHub bundle: {executable} does not exist", file=sys.stderr)
		return 1
	arch = "arm64" if platform.machine() == "arm64" else "x64"
	faults = check_app_layout(app / "Contents" / "Resources" / "app", f"darwin-{arch}")
	# What it redistributes without a notice entry or a licence text
	# (scripts/third_party.py), read from the bundle itself.
	faults += third_party.bundle_faults(app / "Contents" / "Resources")
	if faults:
		for fault in faults:
			print(f"    {fault}", file=sys.stderr)
		return 1
	print(
		"    Resources/app has its entry, its dependencies, its helpers, its wasm, its bash and its tmux,"
		" and Resources/licenses a notice and a licence text for each"
	)
	app_dir = app / "Contents" / "Resources" / "app"
	problem = (
		exercise_bash(app_dir) or exercise_rg(app_dir) or exercise_tmux(app_dir) or exercise_ssh(app_dir)
	)
	if problem is not None:
		print(f"    {problem}", file=sys.stderr)
		return 1
	state = throwaway_state()
	argv, environment = bundle_launch_command(executable, state)
	for directory in ("XDG_CONFIG_HOME", "TMUX_TMPDIR"):
		Path(environment[directory]).mkdir(parents=True, exist_ok=True)
	cli = cli_binary(app / "Contents" / "Resources" / "app", host_platform())
	tmux = tool_program(app / "Contents" / "Resources" / "app", "tmux")
	return run_and_probe(cli, argv, environment, state, places(app_dir, environment, user_data_directory(state)), timeout, settle, tmux, app_dir)


def smoke_layout(repo: Path, app_dir: Path, timeout: float, settle: float, electron_args: list[str]) -> int:
	"""A `Resources/app` laid out by `package-nightly.py --layout-only`, run by
	npm's Electron: the packaged app's tree, on any platform."""
	arch = "arm64" if platform.machine() in ("arm64", "aarch64") else "x64"
	faults = check_app_layout(app_dir, f"{sys.platform}-{arch}")
	if faults:
		for fault in faults:
			print(f"    {fault}", file=sys.stderr)
		return 1
	print("    the layout has its entry, its dependencies, its wasm, its bash and its tmux")
	problem = (
		exercise_bash(app_dir) or exercise_rg(app_dir) or exercise_tmux(app_dir) or exercise_ssh(app_dir)
	)
	if problem is not None:
		print(f"    {problem}", file=sys.stderr)
		return 1
	electron = source_electron(repo)
	problem = exercise_app(electron, app_dir)
	if problem is not None:
		print(f"    {problem}", file=sys.stderr)
		return 1
	state = throwaway_state()
	argv, environment = launch_command(electron, state)
	argv = [argv[0], str(app_dir), *argv[1:], *electron_args]
	for directory in ("HOME", "XDG_CONFIG_HOME", "TMUX_TMPDIR"):
		Path(environment[directory]).mkdir(parents=True, exist_ok=True)
	print(f"    {app_dir} under npm's Electron, the {SMOKE_PROFILE} profile")
	cli = cli_binary(app_dir, host_platform())
	return run_and_probe(cli, argv, environment, state, places(app_dir, environment, user_data_directory(state)), timeout, settle, tool_program(app_dir, "tmux"), app_dir)


def run_and_probe(
	cli: Path,
	argv: list[str],
	environment: dict[str, str],
	state: Path,
	at: dict[str, Path],
	timeout: float,
	settle: float,
	tmux: Path,
	app_dir: Path,
) -> int:
	"""Start the app, require a reply on its control socket, the appearance its
	settings name, an opened folder it outlives and a tmux server that is its
	own, and take it and its state down again whatever happened."""
	socket_name = at["DEVHUB_TMUX_SOCKET_NAME"].name
	schema = config_schema_version(app_dir)
	write_appearance(at["DEVHUB_SETTINGS_FILE"], schema, "dark")
	# A file rather than a pipe: nothing reads a pipe while the app runs, and
	# an app that fills one blocks on its own console.log.
	log_path = state / "app.log"
	log = log_path.open("w")
	process = subprocess.Popen(
		argv,
		env=environment,
		stdout=log,
		stderr=subprocess.STDOUT,
		text=True,
		start_new_session=True,
	)
	log.close()
	app = Session(process)
	try:
		started = time.monotonic()
		try:
			reply = probe(at[CONTROL_SOCKET_VARIABLE], started + timeout)
		except TimeoutError as error:
			print(f"    the app never answered within {timeout:.0f}s ({error})", file=sys.stderr)
			print(
				"    the main process is up but its event loop is not running:\n"
				"    the packaged app answers no IPC at all in this state.",
				file=sys.stderr,
			)
			print(log_tail(log_path), file=sys.stderr)
			return 1
		if not reply.get("ok"):
			print(f"    the app answered, but with a failure: {reply}", file=sys.stderr)
			return 1
		first_line = str(reply.get("message", "")).splitlines()[0:1]
		print(f"    the control socket answered: {first_line[0] if first_line else reply}")

		socket_path = at[CONTROL_SOCKET_VARIABLE]
		remaining = max(started + timeout - time.monotonic(), 10.0)
		version = run_cli(cli, socket_path, ["--version"], state, remaining)
		if version.returncode != 0 or version.stdout.strip() != str(reply.get("message", "")).strip():
			print(f"    devhub --version: status {version.returncode}, {version.stdout!r} {version.stderr!r}", file=sys.stderr)
			return 1
		print(f"    {cli.relative_to(cli.parents[3])} --version answered the same")
		problem = check_appearance(at, schema, log_path)
		if problem is not None:
			print(f"    {problem}", file=sys.stderr)
			print(log_tail(log_path), file=sys.stderr)
			return 1
		print(f"    it wore {SMOKE_THEME_DARK} in dark mode, and asked before taking settings changed outside it")
		(state / "smoke").mkdir()
		(state / "smoke" / "smoke.txt").write_text("DevHub smoke test\n")
		opened = run_cli(cli, socket_path, ["smoke"], state, max(started + timeout - time.monotonic(), 10.0))
		if opened.returncode != 0:
			print(f"    devhub smoke failed ({opened.returncode}): {opened.stderr.strip()}", file=sys.stderr)
			print(log_tail(log_path), file=sys.stderr)
			return 1
		print(f"    devhub smoke opened it: {opened.stdout.strip()}")
		# A file of that Workspace, which has no Agent: its Editor is one of
		# the Workspace's panes — never refused for want of an Agent. The
		# CLI says where it opened (`cliOpens.ts`, 「…のワークスペースのエディタで開きました」).
		edited = run_cli(cli, socket_path, ["smoke/smoke.txt"], state, max(started + timeout - time.monotonic(), 10.0))
		if edited.returncode != 0 or "のワークスペースのエディタで開きました" not in edited.stdout:
			print(f"    devhub smoke/smoke.txt ({edited.returncode}): {edited.stdout.strip()} {edited.stderr.strip()}", file=sys.stderr)
			print(log_tail(log_path), file=sys.stderr)
			return 1
		print(f"    devhub smoke/smoke.txt opened it: {edited.stdout.strip()}")
		# A Workspace starts with nothing: its terminal, as the person starts
		# one, whose tmux server is the one asked about next.
		started_terminal = run_cli(
			cli,
			socket_path,
			["--tell", "pane", "tab", "new", "--workspace", str(state / "smoke")],
			state,
			max(started + timeout - time.monotonic(), 10.0),
		)
		if started_terminal.returncode != 0:
			print(f"    devhub --tell pane tab new ({started_terminal.returncode}): {started_terminal.stdout.strip()} {started_terminal.stderr.strip()}", file=sys.stderr)
			print(log_tail(log_path), file=sys.stderr)
			return 1
		problem = check_tmux_server(tmux, socket_name, environment, started + timeout)
		if problem is not None:
			print(f"    {problem}", file=sys.stderr)
			print(log_tail(log_path), file=sys.stderr)
			return 1
		problem = outlives(app, settle)
		if problem is not None:
			print(f"    {problem}", file=sys.stderr)
			print(log_tail(log_path), file=sys.stderr)
			return 1
		print(f"    and the app was still running {settle:.0f}s later")
		return 0
	finally:
		# A stalled app cannot run its own SIGTERM handler — that needs the very
		# event loop that is gone — so there is nothing gentler than SIGKILL to
		# end it with, and the whole session goes so no child outlives the test.
		app.end(timeout=30)
		# tmux daemonizes out of the session, so a server the app started is
		# ended by name, with the app's own tmux, on the socket directory the
		# run was given.
		if os.access(tmux, os.X_OK):
			subprocess.run(
				[str(tmux), "-L", socket_name, "kill-server"],
				env=environment,
				capture_output=True,
			)
		shutil.rmtree(state, ignore_errors=True)


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("app", type=Path, nargs="?", help="the DevHub.app bundle to start")
	parser.add_argument(
		"--source",
		action="store_true",
		help="start this checkout's source run (apps/desktop/scripts/dev.sh) instead of a bundle",
	)
	parser.add_argument(
		"--layout",
		type=Path,
		help="start a Resources/app laid out by package-nightly.py --layout-only, with npm's Electron",
	)
	parser.add_argument(
		"--electron-arg",
		action="append",
		default=[],
		help="an extra argument for a source run's Electron (repeatable), e.g. --no-sandbox",
	)
	parser.add_argument(
		"--timeout",
		type=float,
		default=90.0,
		help="how long to wait for a reply before calling it stalled",
	)
	parser.add_argument(
		"--settle",
		type=float,
		default=5.0,
		help="how long the app must keep running after the file has opened",
	)
	args = parser.parse_args()
	repo = Path(__file__).resolve().parent.parent
	if args.layout is not None:
		return smoke_layout(repo, args.layout.resolve(), args.timeout, args.settle, args.electron_arg)
	if args.source:
		if args.app is not None:
			parser.error("--source starts this checkout; it takes no bundle")
		return smoke_source(repo, args.timeout, args.settle, args.electron_arg)
	if args.app is None:
		parser.error("name a DevHub.app bundle, or pass --source")
	if args.electron_arg:
		parser.error("--electron-arg is for --source and --layout")
	return smoke(args.app.resolve(), args.timeout, args.settle)


if __name__ == "__main__":
	raise SystemExit(main())
