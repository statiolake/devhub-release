"""What the scripts know of a built DevHub: where its programs are, and the
variables its `devhub` command reads.

The places are `apps/desktop/src/main/shell/layout.json`, which the app
(`appRoot.ts`) and the build (`apps/desktop/scripts/targets.mjs`) read too.
`app_dir` is the directory they are beneath: `apps/desktop` in a checkout,
`Contents/Resources/app` in the packaged app. The variables are
`cli/testdata/known.json`, the table the app and the command are held to.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

from product_metadata import DESKTOP_DIR, REPO_ROOT

LAYOUT = json.loads((DESKTOP_DIR / "src" / "main" / "shell" / "layout.json").read_text())
_VARIABLES = json.loads((REPO_ROOT / "cli" / "testdata" / "known.json").read_text())["variables"]

CONTROL_SOCKET_VARIABLE = _VARIABLES["controlSocket"]
LAUNCH_COMMAND_VARIABLE = _VARIABLES["launchCommand"]

# The tools unpacked for this machine, which the app runs from where they are.
OWN_TOOLS = tuple(tool for tool, row in LAYOUT["programs"].items() if row.get("here"))
# The tools an SSH host is given, carried as tarballs.
HOST_TOOLS = tuple(tool for tool, row in LAYOUT["programs"].items() if row.get("hosts"))


def bundled_app(bundle: Path) -> Path:
	"""DevHub's own directory in `DevHub.app`: what every function here takes as `app_dir`."""
	return bundle / "Contents" / "Resources" / "app"


def speech_directory(bundle: Path) -> Path:
	"""Where the packaged app has the speech recogniser's programs, beside `app_dir`."""
	return Path(os.path.normpath(bundled_app(bundle) / LAYOUT["speechIn"]["packaged"]))


def cli_directory(app_dir: Path) -> Path:
	"""Every platform's build of the `devhub` command, and their digests."""
	return app_dir / LAYOUT["cli"]


def cli_binary(app_dir: Path, platform_name: str) -> Path:
	return cli_directory(app_dir) / platform_name / LAYOUT["cliProgram"]


def host_tools_directory(app_dir: Path) -> Path:
	return app_dir / LAYOUT["hostTools"]


def native_helper(app_dir: Path, name: str) -> Path:
	"""A helper `build-native.mjs` built, by its row of `layout.json`."""
	return app_dir / LAYOUT["native"] / LAYOUT["helpers"][name]


def built_part(app_dir: Path, part: str) -> Path:
	"""What the build makes of DevHub's own sources: a directory, or a file."""
	return app_dir / LAYOUT["built"][part]


def tool_directory(app_dir: Path, tool: str) -> Path:
	"""What the tool's tarball holds: its program, its licences."""
	return app_dir / LAYOUT["tools"] / tool


def tool_program(app_dir: Path, tool: str) -> Path:
	return tool_directory(app_dir, tool) / LAYOUT["programs"][tool]["path"]


def ssh_pkcs11_helper(app_dir: Path) -> Path:
	return tool_directory(app_dir, "openssh") / LAYOUT["sshPkcs11Helper"]


def tool_programs(app_dir: Path, tool: str) -> list[Path]:
	"""Every program the app runs from the tool: its own, and ssh's helper."""
	helpers = [ssh_pkcs11_helper(app_dir)] if tool == "openssh" else []
	return [tool_program(app_dir, tool), *helpers]


def version_problem(app_dir: Path, tool: str) -> str | None:
	"""Run this machine's `tool` for its version, with nothing inherited; None
	when it is the one `product.json` pins, otherwise what was wrong."""
	pinned = json.loads((app_dir / "product.json").read_text()).get(f"{tool}Version")
	flag, before = LAYOUT["programs"][tool]["version"]
	program = tool_program(app_dir, tool)
	try:
		ran = subprocess.run(
			[str(program), flag], env={}, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30
		)
	except (OSError, subprocess.TimeoutExpired) as error:
		return f"{program} did not run: {error}"
	# `ssh -V` answers on stderr.
	said = (ran.stdout.strip() or ran.stderr.strip()).split("\n", 1)[0]
	if ran.returncode != 0 or re.match(rf"{re.escape(f'{before}{pinned}')}(?![\w.+-])", said) is None:
		return f"{program} answered {said!r} (exit {ran.returncode}); product.json pins {before}{pinned}"
	print(f"    the bundled {said} ran")
	return None


def built_outputs(app_dir: Path) -> list[Path]:
	"""One file of everything `build:packages` makes for the app, beside its tools."""
	return [
		app_dir / json.loads((app_dir / "package.json").read_text())["main"],
		built_part(app_dir, "bundles") / "main" / "main.js",
		built_part(app_dir, "preloads") / "shell.js",
		built_part(app_dir, "terminalEngine"),
		built_part(app_dir, "extensionHost") / "host.js",
		built_part(app_dir, "uiRunner") / "worker.js",
		built_part(app_dir, "browserScript") / "worker.js",
		built_part(app_dir, "frameParts") / "parts.css",
		app_dir / "dist" / "shell" / "index.html",
	]


def missing_program(app_dir: Path, program: Path, consequence: str) -> list[str]:
	"""A fault when `program` is not there to run, and what then fails."""
	if os.access(program, os.X_OK):
		return []
	return [f"{program.relative_to(app_dir)} is missing or not executable: {consequence}"]
