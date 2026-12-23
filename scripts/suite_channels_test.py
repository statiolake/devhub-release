#!/usr/bin/env python3
"""What the suites under Electron name of DevHub's calls is declared.

A suite's stand-in for a preload (`apps/desktop/test/*/*.cjs`) and its main
(`*.mjs`) are plain JavaScript, which no typecheck reads: a call renamed, or a
family left out of what the main answers the stand-in with, leaves it with
`undefined` for a channel, and the page waits for an answer nobody gives. So
each name they spell is looked for in the families themselves
(`apps/desktop/src/ipc`, `calls.ts`), loaded as a suite loads them.

A stand-in asks its main for the channels by an event of the suite's own
(`editor-test:channels`), answered with `channelsOf(…)`
(`test/harness/channels.mjs`): the event is what pairs the two, so a stand-in
used by two mains is held to both.

    python3 -m unittest discover -s scripts -p "*_test.py"
"""

from __future__ import annotations

import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

DESKTOP = Path(__file__).resolve().parent.parent / "apps" / "desktop"

# An export of a module of `src/ipc`: a family's members, or None for what is no family.
Exports = dict[str, "list[str] | None"]

ANSWER = "give its family to channelsOf there, or the channel by that name when it is in no family"

MEMBERS = """
const members = (value) => {
	const all = typeof value === "object" && value !== null ? Object.values(value) : [];
	return all.length > 0 && all.every((one) => typeof one?.channel === "string") ? Object.keys(value) : null;
};
const exported = (module) => Object.fromEntries(Object.entries(module).map(([name, value]) => [name, members(value)]));
"""


def declared(desktop: Path) -> dict[str, Exports]:
	"""What each module of `src/ipc` exports, by the module's name."""
	ipc = desktop / "src" / "ipc"
	modules = sorted(one.stem for one in ipc.glob("*.ts") if not re.search(r"\.(test|testKit)$", one.stem))
	entry = "\n".join(
		[
			*(f'import * as m{at} from "./{name}.ts";' for at, name in enumerate(modules)),
			MEMBERS,
			"console.log(JSON.stringify({",
			*(f"\t{json.dumps(name)}: exported(m{at})," for at, name in enumerate(modules)),
			"}));",
		]
	)
	bundle = ["--bundle", "--platform=node", "--format=esm", "--external:electron", "--log-level=error"]
	built = subprocess.run(
		[DESKTOP / "node_modules" / ".bin" / "esbuild", *bundle], input=entry, cwd=ipc, capture_output=True, text=True, check=True
	)
	loaded = subprocess.run(["node", "--input-type=module", "-"], input=built.stdout, capture_output=True, text=True, check=True)
	return json.loads(loaded.stdout)


def source(path: Path) -> str:
	"""The file without its comments."""
	text = re.sub(r"/\*.*?\*/", "", path.read_text(), flags=re.S)
	return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def call_at(text: str, start: int) -> str:
	"""The call whose name begins at `start`, through its last parenthesis."""
	depth = 0
	for token in re.finditer(r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|`(?:[^`\\]|\\.)*`|[()]', text[start:]):
		depth += {"(": 1, ")": -1}.get(token.group(), 0)
		if depth == 0 and token.group() == ")":
			return text[start : start + token.end()]
	return text[start:]


def misspelled(desktop: Path) -> list[str]:
	"""What the suites name that is not declared, or that a main does not answer its stand-in with."""
	modules = declared(desktop)
	families = {name: members for exports in modules.values() for name, members in exports.items() if members is not None}
	tests = desktop / "test"
	mains = {path: source(path) for path in sorted(tests.glob("*/*.mjs"))}
	said: list[str] = []

	for path, text in mains.items():
		where = path.relative_to(desktop)
		for family, member in sorted(set(re.findall(r"\b([A-Z][A-Z_]*_CALLS)\.(\w+)", text))):
			if member not in families.get(family, []):
				said.append(f"{where} names {family}.{member}, which src/ipc does not declare")
		for taken in re.finditer(r"\bconst \{([^}]*)\}\s*=\s*await (?=\w+\()", text):
			module = re.search(r'\bipc/(\w+)\.js"', call_at(text, taken.end()))
			if module is None:
				continue
			for name in re.findall(r"(\w+)(?:\s*:\s*\w+)?\s*(?:,|$)", taken.group(1).strip()):
				if name not in modules.get(module.group(1), {}):
					said.append(f"{where} takes {name} from ipc/{module.group(1)}, which does not export it")

	for path in sorted(tests.glob("*/*.cjs")):
		text, where = source(path), path.relative_to(desktop)
		names = set(re.findall(r"\bchannels\.(\w+)", text))
		if not names:
			continue
		event = re.search(r'\bsendSync\(\s*"([\w:-]+)"', text)
		answering = {
			main: body.index(f'ipcMain.on("{event.group(1)}"') for main, body in mains.items() if event and f'ipcMain.on("{event.group(1)}"' in body
		}
		if not answering:
			said.append(f"{where} names channels, and no suite's main answers what it asks for them with")
		for main, at in answering.items():
			answer = call_at(mains[main], at)
			given = {name for args in re.findall(r"\bchannelsOf\(([^)]*)\)", answer) for name in re.findall(r"\w+", args)}
			known = set(re.findall(r"\b(\w+):", answer)).union(*(families.get(name) or [] for name in given))
			for name in sorted(names - known):
				said.append(f"{where} names {name}, which {main.relative_to(desktop)} does not answer it with: {ANSWER}")
	return said


class SuiteChannels(unittest.TestCase):
	def test_what_the_suites_name_is_declared_and_answered(self) -> None:
		self.assertEqual(misspelled(DESKTOP), [])

	def test_every_suite_with_a_stand_in_is_read(self) -> None:
		read = {path.parent.name for path in (DESKTOP / "test").glob("*/*.cjs") if re.search(r"\bchannels\.\w", source(path))}
		self.assertLessEqual({"browser", "editor", "extensionHost", "shellFocus"}, read)

	def test_a_name_nobody_declares_is_found(self) -> None:
		with tempfile.TemporaryDirectory() as scratch:
			desktop = Path(scratch)
			ipc, suite = desktop / "src" / "ipc", desktop / "test" / "suite"
			ipc.mkdir(parents=True)
			suite.mkdir(parents=True)
			(ipc / "page.ts").write_text(
				'export const PAGE_CALLS = { tell: { channel: "devhub:page:tell" } };\n'
				'export const OTHER_CALLS = { ask: { channel: "devhub:other:ask" } };\n'
			)
			(suite / "preload.cjs").write_text(
				'const channels = ipcRenderer.sendSync("suite-test:channels");\n'
				"// channels.inAComment\n"
				"send(channels.tell); send(channels.port); send(channels.ask);\n"
			)
			(suite / "suite-under-electron.mjs").write_text(
				'const { PAGE_CALLS, GONE_CALLS } = await import(new URL("ipc/page.js", OUT).href);\n'
				'ipcMain.on("suite-test:channels", (event) => {\n'
				"\tevent.returnValue = { ...channelsOf(PAGE_CALLS), port: PORT };\n"
				"});\n"
				"ipcMain.on(PAGE_CALLS.tell.channel, heard);\n"
				"ipcMain.on(PAGE_CALLS.told.channel, heard);\n"
			)
			(suite / "alone.cjs").write_text('const channels = ipcRenderer.sendSync("alone-test:channels");\nsend(channels.tell);\n')
			self.assertEqual(
				misspelled(desktop),
				[
					"test/suite/suite-under-electron.mjs names PAGE_CALLS.told, which src/ipc does not declare",
					"test/suite/suite-under-electron.mjs takes GONE_CALLS from ipc/page, which does not export it",
					"test/suite/alone.cjs names channels, and no suite's main answers what it asks for them with",
					f"test/suite/preload.cjs names ask, which test/suite/suite-under-electron.mjs does not answer it with: {ANSWER}",
				],
			)


if __name__ == "__main__":
	unittest.main()
