/**
 * Holds the source to `docs/bundled-binaries.md`: a program named by a literal
 * in a runtime spawn is on the list below with the reason it is not DevHub's to
 * carry, or is bundled.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../model/testSupport.testKit.js";

const DESKTOP = fileURLToPath(new URL("../..", import.meta.url));

const SYSTEM_PROGRAMS: Readonly<Record<string, string>> = {
	// The POSIX bootstrap: always by its absolute path, never `sh` from a PATH.
	"/bin/sh":
		"the POSIX shell every macOS and Linux has at this path; it runs DevHub's POSIX scripts and execs DevHub's own binaries by path",
	// On whichever machine the runtime is.
	rm: "POSIX base utility",
	mv: "POSIX base utility",
	test: "POSIX base utility",
	sleep: "POSIX base utility",
	true: "POSIX base utility (whether a machine answers, `runtime/ssh.ts`)",
	find: "POSIX base utility (the sweep of a crash's launch scripts, `launchScripts.ts`)",
	ps: "POSIX base utility (process table: the Task Manager, an Agent pane's processes)",
	// This Mac's own, for main's own readings, never a host's.
	"/bin/ps":
		"the process table the Task Manager reads, macOS's (and Linux's) own",
	"/usr/bin/open":
		"macOS's launcher: starts DevHub.app itself (the devhub launcher)",
	"/usr/sbin/sysctl": "macOS system memory reading (Task Manager)",
	"/usr/bin/vm_stat": "macOS system memory reading (Task Manager)",
	"/usr/bin/security":
		"the macOS Keychain: DevHub's secret store on macOS (secrets/secretStore.ts), where the Claude API key is kept",
	git: "the person's git: their repositories, config, hooks and credentials",
	gh: "the person's GitHub CLI: their GitHub sign-in",
	op: "the person's 1Password CLI: their 1Password accounts and its app integration (secrets/sources/op.ts, by the path `[runtimes] op` resolves to)",
};

const DEVHUB_CARRIES = [
	"sh",
	"bash",
	"zsh",
	"node",
	"nodejs",
	"tmux",
	"rg",
	"ssh",
	"env",
	"python",
	"python3",
	"perl",
	"ruby",
];

/** `docs/bundled-binaries.md`, "What an Agent is told to run". */
const AGENT_RUNS: Readonly<Record<string, string>> = {
	"python3 -m http.server":
		"the Agent serves a local HTML file's folder over http so DevHub's browser opens it (a refused navigation, the devhub-browser skill)",
	"bash -c の中のコマンド":
		"the settings say which of an Agent's commands a rule of theirs does not see (`model/configTables/agents.ts`)",
};

const PROGRAM_LITERALS: readonly RegExp[] = [
	/\bargv:\s*\[\s*"([^"]+)"/gu,
	/\b(?:spawn|spawnSync|execFile|execFileSync|nodeSpawn)\(\s*"([^"]+)"/gu,
	// Not a `.json`, which is a file of data: nothing runs one.
	/\bfile:\s*"(?![^"]*\.json")([a-z/][\w./-]*)"/gu,
	/\[\s*"((?:\/[^"]*\/)?(?:sh|bash|zsh|dash|ksh))",\s*"-c",/gu,
	/\brun\(\s*runtime,\s*\[\s*"([^"]+)"/gu,
	/\b(?:sources\.run|output)\(\s*"([^"]+)"/gu,
	/\)\(\s*"([^"]+)",\s*\[/gu,
	/\[\s*"(\/[^"]+)",\s*"-/gu,
	/#!(\/[^\s"`',\\]+)/gu,
];

function runtimeSources(): string[] {
	const found: string[] = [];
	const walk = (directory: string): void => {
		for (const name of readdirSync(directory)) {
			const path = join(directory, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (path.endsWith(".ts") && !isTestSupport(name)) {
				found.push(path);
			}
		}
	};
	for (const root of ["src/main", "src/model", "src/ipc"]) {
		walk(join(DESKTOP, root));
	}
	return found;
}

/** Prose that names a program is not a spawn. */
function code(text: string): string {
	return text
		.split("\n")
		.filter((line) => !/^\s*(?:\*|\/\/|\/\*)/u.test(line))
		.join("\n");
}

function programsIn(text: string): string[] {
	const programs: string[] = [];
	for (const pattern of PROGRAM_LITERALS) {
		for (const match of text.matchAll(pattern)) {
			// `/path/to/…` is a placeholder in prose DevHub hands an Agent.
			if (match[1] !== undefined && !match[1].startsWith("/path/to/")) {
				programs.push(match[1]);
			}
		}
	}
	return programs;
}

describe("the programs DevHub runs", () => {
	const sources = runtimeSources().map((path) => ({
		path: relative(DESKTOP, path),
		text: code(readFileSync(path, "utf8")),
	}));

	it("names no program by a literal that is not bundled or justified", () => {
		const unjustified = sources.flatMap(({ path, text }) =>
			programsIn(text)
				.filter((program) => !(program in SYSTEM_PROGRAMS))
				.map((program) => `${path}: ${program}`),
		);
		expect(unjustified).toEqual([]);
	});

	it("has no default ssh to fall back to", () => {
		const fallbacks = sources.flatMap(({ path, text }) =>
			text
				.split("\n")
				.filter((line) => /(?:\?\?|\|\|)\s*"ssh"/u.test(line))
				.map((line) => `${path}: ${line.trim()}`),
		);
		expect(fallbacks).toEqual([]);
	});

	it("never looks a program up with /usr/bin/env", () => {
		const lookups = sources
			.filter(({ text }) => text.includes("/usr/bin/env"))
			.map(({ path }) => path);
		expect(lookups).toEqual([]);
	});

	// `env -0` prints the login environment and runs nothing, so `env` alone
	// is not caught here; `/usr/bin/env` is, above.
	it("starts no bash, node, tmux, rg or ssh by name from a script", () => {
		const carried = DEVHUB_CARRIES.filter((name) => name !== "env").join("|");
		const started = new RegExp(
			`(?:^|[\\s;|&({\`'"])(?:exec\\s+|command\\s+)?(?:${carried})\\s+-[A-Za-z0-9]`,
			"u",
		);
		const offenders = sources.flatMap(({ path, text }) =>
			text
				.split("\n")
				.filter((line) => started.test(line))
				.filter(
					(line) => !Object.keys(AGENT_RUNS).some((run) => line.includes(run)),
				)
				.map((line) => `${path}: ${line.trim()}`),
		);
		expect(offenders).toEqual([]);
	});

	// `docs/bundled-binaries.md`, "The third exception".
	it("downloads no binary at runtime, but a language server package the person named", () => {
		const downloads = sources
			.filter(({ path }) => path !== "src/main/languageServers/fetch.ts")
			.flatMap(({ path, text }) =>
				text
					.split("\n")
					.filter((line) =>
						/releases\/download|nodejs\.org\/dist|DownloadUrl/u.test(line),
					)
					.map((line) => `${path}: ${line.trim()}`),
			);
		expect(downloads).toEqual([]);
	});

	it("fetches a language server package only in one module", () => {
		const fetching = sources
			.filter(({ text }) => /releases\/download/u.test(text))
			.map(({ path }) => path);
		expect(fetching).toEqual(["src/main/languageServers/fetch.ts"]);
	});

	// `docs/bundled-binaries.md`, "The second exception".
	it("fetches a release only where an extension is installed", () => {
		const fetching = sources
			.filter(({ text }) => /"release",\s*"download"/u.test(text))
			.map(({ path }) => path);
		expect(fetching).toEqual(["src/main/extensions/install.ts"]);
	});

	it("is a list that names nothing DevHub carries", () => {
		for (const name of DEVHUB_CARRIES) {
			expect(Object.keys(SYSTEM_PROGRAMS)).not.toContain(name);
		}
	});

	it("sees every shape a spawn takes", () => {
		expect(
			programsIn(
				[
					'argv: ["bash", "-c", x]',
					'spawn("node", [])',
					'{ file: "tmux", args }',
					'return ["sh", "-c", SCRIPT]',
					'run(runtime, ["git", "--version"])',
					'output("python3", [])',
					'outputOf(seen)("perl", ["-e"])',
					'["/usr/local/bin/zsh", "-l"]',
					"`#!/usr/bin/env bash\\n`",
				].join("\n"),
			),
		).toEqual(
			expect.arrayContaining([
				"bash",
				"node",
				"tmux",
				"sh",
				"git",
				"python3",
				"perl",
				"/usr/local/bin/zsh",
				"/usr/bin/env",
			]),
		);
	});
});
