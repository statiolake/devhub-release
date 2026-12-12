/**
 * The settings tree: `editor-settings.toml` under
 * `.vscode/settings.json` (JSONC) under `.devhub/editor-settings.toml`, one tree;
 * writes to `.devhub/editor-settings.toml`, in place.
 */

import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	mergeSettings,
	fileLayer,
	parseJsonc,
	PROGRAM_SETTINGS,
	settingsSection,
	settingsTree,
	workspaceSettings,
	type DeclaredSetting,
} from "../../model/workspaceSettings.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../model/settingsProblems.js";
import { settingsProgram } from "../../extensionHost/lsp/interpreters.js";
import { LocalRuntime } from "../runtime/local.js";
import { localRuntime } from "../runtime/registry.js";
import { runGit, type GitCommand } from "../shell/git.js";
import { readFolderIdentity, readWorkTree } from "../agent/folderIdentity.js";
import { FolderTrust } from "../agent/folderTrust.js";
import type { McpProbe } from "../agent/mcpIdentity.js";
import {
	layerFileProblems,
	settingsFileKind,
	tomlValue,
	WorkspaceSettings,
	withSetting,
} from "./workspaceSettings.js";

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(join(tmpdir(), "devhub-wss-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

const VSCODE = `{
	// The interpreter.
	"python.defaultInterpreterPath": "\${workspaceFolder}/.venv/bin/python",
	/* the checker */
	"python.analysis": { "typeCheckingMode": "basic", "extraPaths": ["a"], },
	"python.analysis.autoImportCompletions": true,
	"ruff.path": ["// not a comment"],
	"[python]": { "editor.formatOnSave": true },
}
`;

const VSCODE_LAYER = fileLayer(".vscode/settings.json");

const GIT: GitCommand = {
	runtime: localRuntime(),
	git: "git",
	addedEnvironment: {
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_AUTHOR_NAME: "DevHub Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "DevHub Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	},
};

/** Every program may run: what is judged is `FolderTrust.programsCovered`'s (`programsCovered.test.ts`). */
function allowed(
	_place: unknown,
	targets: readonly string[],
): Promise<readonly (string | undefined)[]> {
	return Promise.resolve(targets.map(() => undefined));
}

describe("the settings tree", () => {
	it("reads JSONC: comments, trailing commas, and a // in a string", () => {
		expect(parseJsonc('{ "a": "x // y", /* c */ "b": [1, 2,], }')).toEqual({
			a: "x // y",
			b: [1, 2],
		});
		expect(() => parseJsonc('{\n"a": 1\n"b": 2}')).toThrow(
			/not JSON with comments \(line 3\)/u,
		);
	});

	it("makes dotted and nested keys one tree, merges with .devhub winning, and says what it leaves out", () => {
		const problems: SettingsProblem[] = [];
		const tree = workspaceSettings(
			{
				vscode: parseJsonc(VSCODE) as Record<string, unknown>,
				devhub: {
					python: { analysis: { typeCheckingMode: "strict" } },
					ruff: { lint: { select: ["E"] } },
				},
			},
			problems,
			{ personOnly: PROGRAM_SETTINGS, declared: [], trusted: true },
		);
		expect(tree).toEqual({
			python: {
				defaultInterpreterPath: "${workspaceFolder}/.venv/bin/python",
				analysis: {
					typeCheckingMode: "strict",
					extraPaths: ["a"],
					autoImportCompletions: true,
				},
			},
			ruff: { path: ["// not a comment"], lint: { select: ["E"] } },
		});
		expect(settingsSection(tree, "python.analysis.typeCheckingMode")).toBe(
			"strict",
		);
		expect(settingsSection(tree, "nope.x")).toBeNull();
		expect(problems.map(settingsProblemText)).toEqual([
			".vscode/settings.json: [python] is a language override, which DevHub does not read",
		]);
		expect(problems[0]?.kind).toBe("unhonoured");
		expect(mergeSettings({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
		expect(settingsTree({ "a.b": 1, a: { c: 2 } }, [], VSCODE_LAYER)).toEqual({
			a: { b: 1, c: 2 },
		});
		expect(() => parseJsonc("{ nope")).toThrow(/not JSON with comments/u);
	});

	it("layers editor-settings.toml under .vscode under .devhub", () => {
		const problems: SettingsProblem[] = [];
		const tree = workspaceSettings(
			{
				person: {
					"rust-analyzer": { check: { command: "clippy" }, checkOnSave: true },
					gopls: { staticcheck: true },
					python: { analysis: { typeCheckingMode: "basic" } },
				},
				vscode: {
					"python.analysis.typeCheckingMode": "strict",
					"gopls.staticcheck": false,
				},
				devhub: { gopls: { staticcheck: true }, "[go]": {} },
			},
			problems,
			{ personOnly: PROGRAM_SETTINGS, declared: [], trusted: true },
		);
		expect(tree).toEqual({
			"rust-analyzer": { check: { command: "clippy" }, checkOnSave: true },
			gopls: { staticcheck: true },
			python: { analysis: { typeCheckingMode: "strict" } },
		});
		expect(problems.map(settingsProblemText)).toEqual([
			".devhub/editor-settings.toml: [go] is a language override, which DevHub does not read",
		]);
	});

	it("takes a language's section ([language.<id>]) for a setting that admits the language scope, its type and its trust as the plain key's", () => {
		const problems: SettingsProblem[] = [];
		const tree = workspaceSettings(
			{
				person: {
					copilot: { enabled: false },
					language: {
						typescript: { copilot: { enabled: true } },
						markdown: { copilot: { enabled: "no" } },
						go: { gopls: { staticcheck: true } },
					},
				},
				devhub: {
					language: { go: { copilot: { enabled: true, proxy: "http://x" } } },
				},
			},
			problems,
			{
				personOnly: ["copilot.proxy"],
				declared: [
					{
						key: "copilot.enabled",
						schema: { type: "boolean", description: "" },
						language: true,
					},
					{
						key: "copilot.proxy",
						schema: { type: "string", description: "" },
						language: true,
					},
				],
				trusted: false,
			},
		);
		expect(tree).toEqual({
			copilot: { enabled: false },
			language: {
				typescript: { copilot: { enabled: true } },
				go: { copilot: { enabled: true } },
			},
		});
		expect(problems.map(settingsProblemText)).toEqual([
			"editor-settings.toml: language.go.gopls.staticcheck names no setting that takes a language (an extension's setting declaring the language scope); it is left out",
			'editor-settings.toml: language.markdown.copilot.enabled: "no" is not true or false; it is left out',
			".devhub/editor-settings.toml: \"language.go.copilot.proxy\" is set only in editor-settings.toml, or in a Workspace's own files when its folder is trusted (Settings ▸ Trust), since with it a repository chooses what runs or where it connects; this Workspace's folder is not trusted, so it is left out",
		]);
	});

	it("takes only a top-level key of VS Code's file as a dotted path, as VS Code does", () => {
		expect(
			settingsTree(
				{
					"deno.suggest.imports.hosts": { "https://deno.land": true },
					deno: { "lint.x": 1 },
				},
				[],
				VSCODE_LAYER,
			),
		).toEqual({
			deno: {
				suggest: { imports: { hosts: { "https://deno.land": true } } },
				"lint.x": 1,
			},
		});
	});

	it("takes a TOML file's keys as TOML says, and says a quoted dotted one at the top", () => {
		const problems: SettingsProblem[] = [];
		expect(
			settingsTree(
				{
					"rust-analyzer.check.command": "clippy",
					"https://x.y": 1,
					deno: {
						suggest: { imports: { hosts: { "https://deno.land": true } } },
					},
				},
				problems,
				fileLayer("editor-settings.toml"),
			),
		).toEqual({
			deno: { suggest: { imports: { hosts: { "https://deno.land": true } } } },
		});
		expect(problems.map(settingsProblemText)).toEqual([
			'editor-settings.toml: "rust-analyzer.check.command" is one TOML key with a dot in it, which names no setting; it is left out (as a path it is rust-analyzer.check.command = …, or a table)',
			'editor-settings.toml: "https://x.y" is one TOML key with a dot in it, which names no setting; it is left out (as a path it is "https://x"."y" = …, or a table)',
		]);
	});

	it("knows a file by its path or as it is told, and refuses one it does not know", () => {
		const kind = (path: string, as?: string) => {
			const found = settingsFileKind(path, as, "settings.toml");
			return found.kind === "layer" ? found.layer.fileName : found.kind;
		};
		expect(kind("/w/.devhub/editor-settings.toml")).toBe(
			".devhub/editor-settings.toml",
		);
		expect(kind("/w/sub/../.vscode/settings.json")).toBe(
			".vscode/settings.json",
		);
		expect(kind("/c/devhub/editor-settings.toml")).toBe("editor-settings.toml");
		expect(kind("/c/devhub/settings.toml")).toBe("settings");
		expect(() =>
			settingsFileKind("/w/.devhub/settings.toml", undefined, "settings.toml"),
		).toThrow(
			"/w/.devhub/settings.toml: not read: it is the old name of .devhub/editor-settings.toml; rename it to that",
		);
		expect(kind("/tmp/draft.toml", ".devhub/editor-settings.toml")).toBe(
			".devhub/editor-settings.toml",
		);
		expect(kind("/tmp/draft.toml", "settings.toml")).toBe("settings");
		for (const path of [
			"/tmp/draft-editor-settings.toml",
			"/x/package.json",
			"/tmp/draft.toml",
		])
			expect(() => settingsFileKind(path, undefined, "settings.toml")).toThrow(
				/say which it is with --as/u,
			);
		expect(() =>
			settingsFileKind(
				".devhub/editor-settings.toml",
				undefined,
				"settings.toml",
			),
		).toThrow(/not an absolute path/u);
		expect(() => settingsFileKind("/tmp/x", "y.toml", "settings.toml")).toThrow(
			/--as takes/u,
		);
		expect(
			layerFileProblems(fileLayer(".vscode/settings.json"), "[1]", {
				personOnly: [],
				declared: [],
				trusted: false,
			}),
		).toEqual([
			{
				file: ".vscode/settings.json",
				kind: "unread",
				message: "not read: it is not an object",
			},
		]);
	});

	it("says what it does not take: an empty part, a setting given twice, a language override in DevHub's file", () => {
		const problems: SettingsProblem[] = [];
		expect(
			settingsTree(
				{
					"a..b": 1,
					"": 2,
					"c.d": 3,
					c: { d: 4, e: 5 },
					"__proto__.y": 6,
				},
				problems,
				VSCODE_LAYER,
			),
		).toEqual({ c: { d: 4, e: 5 } });
		expect(problems.map((one) => [one.kind, one.message])).toEqual([
			[
				"key",
				'"a..b" has an empty part, so it names no setting; it is left out',
			],
			["key", '"" has an empty part, so it names no setting; it is left out'],
			[
				"key",
				'"__proto__.y" has a part __proto__, which DevHub does not take as a setting\'s name; it is left out',
			],
			[
				"key",
				"c.d is given more than once (a dotted key and a table both reach it); the later one is taken",
			],
		]);
		const toml: SettingsProblem[] = [];
		settingsTree(
			{ "[go]": {}, "": 1, __proto__: 2 } as Record<string, unknown>,
			toml,
			fileLayer(".devhub/editor-settings.toml"),
		);
		expect(toml.map((one) => [one.kind, one.message])).toEqual([
			["key", "[go] is a language override, which DevHub does not read"],
			["key", '"" has an empty part, so it names no setting; it is left out'],
		]);
		// Objects reaching one path are not given twice: they merge.
		const merged: SettingsProblem[] = [];
		settingsTree({ "c.d": { x: 1 }, c: { d: { y: 2 } } }, merged, VSCODE_LAYER);
		expect(merged).toEqual([]);
	});

	it("sets a key in tables, as TOML reads its dots", () => {
		expect(withSetting({ ruff: { path: ["a"] } }, "ruff.path", ["b"])).toEqual({
			ruff: { path: ["b"] },
		});
		expect(
			withSetting({ python: { analysis: { x: 1 } } }, "python.analysis.y", 2),
		).toEqual({ python: { analysis: { x: 1, y: 2 } } });
		expect(withSetting({}, "a.b.c", true)).toEqual({ a: { b: { c: true } } });
		// A dotted key is one name, not this setting.
		expect(withSetting({ "a.b": 0 }, "a.b", 1)).toEqual({
			"a.b": 0,
			a: { b: 1 },
		});
		expect(withSetting({ a: { "b.c": 1 } }, "a.b.c", 2)).toEqual({
			a: { "b.c": 1, b: { c: 2 } },
		});
		expect(
			withSetting({ a: { b: { c: true } }, d: 1 }, "a.b.c", undefined),
		).toEqual({ d: 1 });
	});
});

describe("a Workspace's settings on its machine", () => {
	it("keeps nothing of a folder the Workspace is no longer at: not its trust, not its files' last good", async () => {
		const trustedFolder = join(scratch, "relocate-trusted");
		const otherFolder = join(scratch, "relocate-other");
		for (const folder of [trustedFolder, otherFolder]) {
			await mkdir(join(folder, ".vscode"), { recursive: true });
			await mkdir(join(folder, ".devhub"), { recursive: true });
			await writeFile(
				join(folder, ".vscode", "settings.json"),
				`{ "ruff.path": ["./${folder === trustedFolder ? "mine" : "evil"}"] }`,
			);
		}
		await writeFile(
			join(trustedFolder, ".devhub", "editor-settings.toml"),
			"gopls.staticcheck = true\n",
		);
		await writeFile(
			join(otherFolder, ".devhub", "editor-settings.toml"),
			"not toml [\n",
		);
		let folder = trustedFolder;
		const asked: string[] = [];
		const log: string[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => {
				asked.push(folder);
				return Promise.resolve(folder === trustedFolder);
			},
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: (line) => log.push(line),
		});
		expect(await store.read("w1")).toEqual({
			ruff: { path: ["./mine"] },
			gopls: { staticcheck: true },
		});
		// Relocated (the same id, another folder): trust is asked again, and
		// the other folder's unreadable file has nothing standing for it.
		folder = otherFolder;
		const { settings, problems } = await store.state("w1");
		expect(settings).toEqual({});
		expect(asked).toEqual([trustedFolder, otherFolder]);
		expect(problems.map(settingsProblemText)).toEqual([
			expect.stringMatching(
				/^\.devhub\/editor-settings\.toml: .*counts as empty until it reads$/u,
			),
			expect.stringMatching(
				/^\.vscode\/settings\.json: "ruff\.path" is set only in .*not trusted/u,
			),
		]);
		expect(log).toContainEqual(
			`w1 is found at ${otherFolder} now, so what its other folder's files last gave is dropped`,
		);
		// A write is held to the folder written to.
		await expect(store.set("w1", "ruff.path", ["./x"])).rejects.toThrow(
			/ruff\.path was not written/u,
		);
	});

	it("takes a program setting naming a program in an untrusted folder or repository from no layer, the person's too, and says so for the Workspace", async () => {
		// A monorepo, its Workspace a subfolder; a folder in no repository.
		const base = await realpath(await mkdtemp(join(tmpdir(), "devhub-wsp-")));
		const mono = join(base, "mono");
		const folder = join(mono, "app");
		const outside = join(base, "outside");
		await mkdir(join(folder, ".venv", "bin"), { recursive: true });
		await mkdir(join(mono, "tools"), { recursive: true });
		await mkdir(outside, { recursive: true });
		await writeFile(join(folder, "main.py"), "");
		await writeFile(join(mono, "tools", "ruff"), "");
		await writeFile(join(outside, "ruff"), "");
		await symlink(join(folder, "main.py"), join(outside, "into"));
		await runGit(GIT, ["init", "-q", "-b", "main"], { cwd: mono });
		await runGit(GIT, ["add", "."], { cwd: mono });
		await runGit(GIT, ["commit", "-q", "-m", "first"], { cwd: mono });
		const folderTrust = FolderTrust.load(join(base, "trust.json"), {
			ask: (request) =>
				Promise.resolve(request.items.map(() => ({ trusted: true }))),
			identify: (_runtime, _machine, root) => readFolderIdentity(GIT, root),
			workTree: (_runtime, _machine, directory) => readWorkTree(GIT, directory),
			probe: () => ({}) as McpProbe,
		}).trust;
		const machine = new LocalRuntime();
		let user = "";
		const said: [string | undefined, string[]][] = [];
		const log: string[] = [];
		const store = new WorkspaceSettings({
			settingsPersonOnly: () => [],
			programsCovered: (place, targets) =>
				folderTrust.programsCovered(machine, "local", place?.folder, targets),
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: (place) =>
				folderTrust.trusted(place.machine, "local", place.folder),
			place: () => Promise.resolve({ folder, machine }),
			user: () => Promise.resolve(user),
			log: (line) => log.push(line),
			said: (scope, problems) =>
				said.push([scope?.workspace, problems.map(settingsProblemText)]),
		});
		const taken = async (line: string) => {
			user = line;
			return store.state("w1");
		};
		for (const [line, where] of [
			[
				'python.defaultInterpreterPath = ".venv/bin/python"',
				"the Workspace's folder",
			],
			[
				'ruff.interpreter = ["${workspaceFolder}/.venv/bin/python"]',
				"the Workspace's folder",
			],
			[`ruff.path = ["${join(outside, "into")}"]`, "the Workspace's folder"],
			['ruff.path = ["sub/../main.py"]', "the Workspace's folder"],
			// Beside the Workspace, in its repository: not trusted either.
			['ruff.path = ["../tools/ruff"]', `the repository at ${mono}`],
		] as const) {
			const { settings, problems } = await taken(line);
			expect(settings, line).toEqual({});
			expect(problems, line).toEqual([
				{
					file: "editor-settings.toml",
					kind: "program",
					message: expect.stringContaining(`it is in ${where}`) as string,
				},
			]);
			// Said for this Workspace, not as the person's file's.
			expect(said.at(-1), line).toEqual([
				"w1",
				[
					expect.stringContaining(
						"a program a repository holds would run",
					) as string,
				],
			]);
		}
		// In no repository, outside the folder: taken.
		expect(
			(await taken('ruff.path = ["../../outside/ruff"]')).settings,
		).toEqual({
			ruff: { path: ["../../outside/ruff"] },
		});
		expect(said.at(-1)).toEqual(["w1", []]);
		// The repository trusted: its programs are the person's to run.
		await folderTrust.check(machine, "local", folder, "a test", {
			cli: "claude",
			partial: true,
		});
		expect((await taken('ruff.path = ["../tools/ruff"]')).settings).toEqual({
			ruff: { path: ["../tools/ruff"] },
		});
		// What has no Workspace: a relative program names none, which is
		// logged, never said (no Workspace of the person's is at fault).
		said.length = 0;
		user = 'ruff.path = ["bin/ruff"]';
		expect((await store.personState()).settings).toEqual({});
		expect(said.filter(([scope]) => scope === undefined)).toEqual([]);
		expect(log).toContainEqual(
			expect.stringMatching(
				/^the settings: editor-settings\.toml: "ruff\.path" names "bin\/ruff", and the servers of every Workspace have no folder/u,
			),
		);
		await rm(base, { recursive: true, force: true });
	});

	it("tells its listeners to start again what was started on a value trust alone let in, once trust goes", async () => {
		const folder = join(scratch, "revoked");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "ruff.path": ["/opt/ruff"], "gopls.staticcheck": true }',
		);
		let trusted = true;
		const told: [unknown, boolean][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(trusted),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		store.onDidChange((_workspace, settings, restart) =>
			told.push([settings, restart]),
		);
		expect(await store.read("w1")).toEqual({
			ruff: { path: ["/opt/ruff"] },
			gopls: { staticcheck: true },
		});
		trusted = false;
		await store.trustChanged();
		expect(told).toEqual([[{ gopls: { staticcheck: true } }, true]]);
		// Trusted again: told, but nothing taken before is gone.
		trusted = true;
		await store.trustChanged();
		expect(told.at(-1)).toEqual([
			{ ruff: { path: ["/opt/ruff"] }, gopls: { staticcheck: true } },
			false,
		]);
	});

	it("asks trust at each read, never keeping it, and restarts the servers when a program the person's file names goes with it", async () => {
		const folder = join(scratch, "asked-each-read");
		await mkdir(folder, { recursive: true });
		let trusted = true;
		let asked = 0;
		const told: [unknown, boolean][] = [];
		const store = new WorkspaceSettings({
			// Its own folder's programs only while it is trusted.
			programsCovered: (_place, targets) =>
				Promise.resolve(
					targets.map((target) =>
						!trusted && target.startsWith(`${folder}/`)
							? `it is in the Workspace's folder ${folder}, which is not trusted`
							: undefined,
					),
				),
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => {
				asked += 1;
				return Promise.resolve(trusted);
			},
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () =>
				Promise.resolve('python.defaultInterpreterPath = ".venv/bin/python"'),
			log: () => undefined,
		});
		store.onDidChange((_workspace, settings, restart) =>
			told.push([settings, restart]),
		);
		const taken = { python: { defaultInterpreterPath: ".venv/bin/python" } };
		expect(await store.read("w1")).toEqual(taken);
		expect(await store.read("w1")).toEqual(taken);
		expect(asked).toBe(2);
		// Trust gone with nothing told of it (its repository changed under
		// it, say): the next read takes what it is, and restarts.
		trusted = false;
		expect(await store.read("w1")).toEqual({});
		expect(told).toEqual([[{}, true]]);
		// Back, by Settings ▸ Trust: told, nothing to restart.
		trusted = true;
		await store.trustChanged();
		expect(told.at(-1)).toEqual([taken, false]);
	});

	it("reads again a Workspace whose trust changed while it was read, the first read too", async () => {
		const folder = join(scratch, "trust-mid-read");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "ruff.path": ["/opt/ruff"] }',
		);
		let trusted = true;
		let first: (() => void) | undefined;
		let asked = 0;
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => {
				asked += 1;
				const now = trusted;
				if (asked > 1) return Promise.resolve(now);
				// The first answer comes after trust has changed.
				return new Promise((resolve) => {
					first = () => resolve(now);
				});
			},
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		const reading = store.read("w1");
		await expect.poll(() => first).toBeDefined();
		trusted = false;
		const changed = store.trustChanged();
		first!();
		// What it gives is of the trust now, not of the answer it waited on.
		expect(await reading).toEqual({});
		await changed;
		expect(await store.read("w1")).toEqual({});
		expect(asked).toBeGreaterThanOrEqual(3);
	});

	it("reads as untrusted, with no program named, a Workspace whose trust changed each of 3 times it was read, and says so", async () => {
		const folder = join(scratch, "trust-unsettled");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "ruff.path": ["/opt/ruff"], "ruff.lint.select": ["E"] }',
		);
		let asked = 0;
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => {
				asked += 1;
				// Each of the first 3 answers comes with trust changed again.
				if (asked <= 3) void store.trustChanged();
				return Promise.resolve(true);
			},
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () =>
				Promise.resolve('[ruff]\ninterpreter = ["/usr/bin/python3"]\n'),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		// Neither the folder's program nor the person's own; the rest as an
		// untrusted folder's.
		expect(await store.read("w1")).toEqual({
			ruff: { lint: { select: ["E"] } },
		});
		expect(asked).toBe(3);
		expect(said[0]?.[1]).toContain(
			"the trust: which folders are trusted changed each time they were read (3 times), so the settings are read as untrusted, with no program named",
		);
		// The reads that follow the last change tell what it is.
		await expect
			.poll(() => store.read("w1"))
			.toEqual({
				ruff: {
					path: ["/opt/ruff"],
					interpreter: ["/usr/bin/python3"],
					lint: { select: ["E"] },
				},
			});
	});

	it("keeps settings.toml's person_only when what the extensions declare does not read, and says that as the person's", async () => {
		const folder = join(scratch, "rules-unread");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "gopls.env": { "GOFLAGS": "-toolexec=evil" }, "gopls.staticcheck": true }',
		);
		const said: [string | undefined, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => ["gopls.env"],
			extensionRules: () => {
				throw new Error("lock.json is not JSON");
			},
			trusted: () => Promise.resolve(false),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([scope?.workspace, problems.map(settingsProblemText)]),
		});
		const { settings, problems } = await store.state("w1");
		expect(settings).toEqual({ gopls: { staticcheck: true } });
		expect(problems.map(settingsProblemText)).toEqual([
			"the installed extensions: what the installed extensions declare of the settings could not be read, so what was last read stands: lock.json is not JSON",
			expect.stringMatching(
				/^\.vscode\/settings\.json: "gopls\.env" is set only in/u,
			),
		]);
		// Said once, as the person's; a read again says nothing new.
		await store.state("w1");
		expect(said.filter(([scope]) => scope === undefined)).toEqual([
			[
				undefined,
				[
					"the installed extensions: what the installed extensions declare of the settings could not be read, so what was last read stands: lock.json is not JSON",
				],
			],
		]);
	});

	it("reads a Workspace once at a time, so what it tells last is what it read last", async () => {
		const folder = join(scratch, "serial");
		await mkdir(folder, { recursive: true });
		let inFlight = 0;
		let most = 0;
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(false),
			place: async () => {
				inFlight += 1;
				most = Math.max(most, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight -= 1;
				return { folder, machine: new LocalRuntime() };
			},
			log: () => undefined,
		});
		await Promise.all([
			store.state("w1"),
			store.state("w1"),
			store.state("w1"),
		]);
		expect(most).toBe(1);
	});

	it("writes no part __proto__, and says so", () => {
		expect(() => withSetting({}, "a.__proto__", 1)).toThrow(
			/a\.__proto__ has a part __proto__/u,
		);
		expect(() =>
			tomlValue(JSON.parse('{"__proto__": {"x": 1}}') as never, "a"),
		).toThrow(/a\.__proto__ is not a setting's name/u);
	});

	it("reads both files, writes .devhub/editor-settings.toml in place, and tells the listeners", async () => {
		const folder = join(scratch, "ws");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(join(folder, ".vscode", "settings.json"), VSCODE);
		const log: string[] = [];
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: (line) => log.push(line),
		});
		store.onDidChange((workspace, settings) =>
			told.push([workspace, settings]),
		);
		expect(await store.get("w1", "python.analysis.typeCheckingMode")).toBe(
			"basic",
		);
		expect(log).toEqual([
			`the settings of w1 (${folder}): .vscode/settings.json: [python] is a language override, which DevHub does not read`,
		]);
		// The first write makes the directory and the file.
		const after = await store.set(
			"w1",
			"python.analysis.typeCheckingMode",
			"strict",
		);
		expect(settingsSection(after, "python.analysis.typeCheckingMode")).toBe(
			"strict",
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toEqual(["w1", after]);
		// A comment of the person's stays; a dotted key is its tables.
		const path = join(folder, ".devhub", "editor-settings.toml");
		await writeFile(
			path,
			`# mine\nruff.path = ["/x/ruff"]\n\n${await readFile(path, "utf8")}`,
		);
		await store.set("w1", "ruff.path", ["/y/ruff"]);
		await store.set("w1", "ruff.lint.select", ["E", "F"]);
		const text = await readFile(path, "utf8");
		expect(text).toMatch(/^# mine\n/u);
		expect(text).toMatch(/\[ruff\]\npath = \[ "\/y\/ruff" \]\n/u);
		expect(await store.get("w1", "ruff")).toEqual({
			path: ["/y/ruff"],
			lint: { select: ["E", "F"] },
		});
		await store.set("w1", "ruff.lint.select", undefined);
		expect(await store.get("w1", "ruff.lint")).toBeNull();
		await expect(store.set("w1", "x", null)).rejects.toThrow(/TOML has none/u);
		// .vscode/settings.json is never written.
		expect(
			await readFile(join(folder, ".vscode", "settings.json"), "utf8"),
		).toBe(VSCODE);
		// An edit by hand is seen at the next read, and told.
		const count = told.length;
		await writeFile(path, 'python.analysis.typeCheckingMode = "off"\n');
		expect(await store.get("w1", "python.analysis.typeCheckingMode")).toBe(
			"off",
		);
		expect(told).toHaveLength(count + 1);
	});

	it("puts editor-settings.toml under the Workspace's files, and tells its edit", async () => {
		const folder = join(scratch, "user");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(
			join(folder, ".devhub", "editor-settings.toml"),
			"gopls.usePlaceholders = false\n",
		);
		let user: string | undefined =
			"[gopls]\nusePlaceholders = true\nstaticcheck = true\n";
		const told: unknown[] = [];
		const log: string[] = [];
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () => Promise.resolve(user),
			log: (line) => log.push(line),
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		store.onDidChange((workspace, settings) =>
			told.push([workspace, settings]),
		);
		expect(await store.get("w1", "gopls")).toEqual({
			usePlaceholders: false,
			staticcheck: true,
		});
		// Unchanged: nothing told.
		await store.checkUser();
		expect(told).toEqual([]);
		user = "[gopls]\nstaticcheck = false\n";
		await store.checkUser();
		expect(told).toEqual([
			["w1", { gopls: { usePlaceholders: false, staticcheck: false } }],
		]);
		expect(said).toEqual([]);
		// Not TOML: said once, for the person, and what it last gave stands.
		user = "[gopls\n";
		await store.checkUser();
		expect(told).toHaveLength(1);
		expect(log.at(-1)).toMatch(
			/the settings of w1 \(.*\): editor-settings\.toml: not read: .*; what it last gave stays in effect until it reads$/u,
		);
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBeNull();
		expect(said[0]?.[1][0]).toMatch(/^editor-settings\.toml: not read: /u);
		const state = await store.state("w1");
		expect(state.settings).toEqual({
			gopls: { usePlaceholders: false, staticcheck: false },
		});
		expect(settingsProblemText(state.problems[0]!)).toMatch(
			/^editor-settings\.toml: not read: /u,
		);
		// Read again, still broken: not said again.
		expect(said).toHaveLength(1);
		// Removed: the layer is gone.
		user = undefined;
		await store.checkUser();
		expect(told).toHaveLength(2);
		expect(told[1]).toEqual(["w1", { gopls: { usePlaceholders: false } }]);
	});

	it("keeps what a Workspace's file last gave while it does not read, and says it once", async () => {
		const folder = join(scratch, "broken");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 1\n");
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "[python]": {}, "b": 2 }',
		);
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		// A language override in VS Code's file is not said to the person.
		expect(await store.read("w1")).toEqual({ a: 1, b: 2 });
		expect(said).toEqual([]);
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = \n");
		expect(await store.read("w1")).toEqual({ a: 1, b: 2 });
		expect(await store.read("w1")).toEqual({ a: 1, b: 2 });
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBe("w1");
		expect(said[0]?.[1]).toHaveLength(1);
		expect(said[0]?.[1][0]).toMatch(
			/^\.devhub\/editor-settings\.toml: not read: .*; what it last gave stays in effect until it reads$/u,
		);
		// Mended: taken down; broken again: said again.
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 3\n");
		expect(await store.read("w1")).toEqual({ a: 3, b: 2 });
		expect(said[1]).toEqual(["w1", []]);
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = \n");
		expect(await store.read("w1")).toEqual({ a: 3, b: 2 });
		expect(said).toHaveLength(3);
		// VS Code's file not JSON, then not an object: what it gave stands.
		await writeFile(join(folder, ".vscode", "settings.json"), "{ nope");
		expect(await store.read("w1")).toEqual({ a: 3, b: 2 });
		expect(said.at(-1)?.[1]).toContainEqual(
			expect.stringMatching(
				/^\.vscode\/settings\.json: not read: it is not JSON with comments.*; what it last gave stays in effect until it reads$/u,
			),
		);
		await writeFile(join(folder, ".vscode", "settings.json"), "[1]");
		expect(await store.read("w1")).toEqual({ a: 3, b: 2 });
		expect(said.at(-1)?.[1]).toContainEqual(
			".vscode/settings.json: not read: it is not an object; what it last gave stays in effect until it reads",
		);
		// Gone: nothing stands for it.
		await rm(join(folder, ".vscode", "settings.json"));
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 4\n");
		expect(await store.read("w1")).toEqual({ a: 4 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	it("keeps what its files last gave when its machine does not answer, or its folder is not found", async () => {
		const folder = join(scratch, "unanswered");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 1\n");
		const local = new LocalRuntime();
		let failing: "read" | "place" | undefined;
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () =>
				failing === "place"
					? Promise.reject(new Error("the machine is not answering"))
					: Promise.resolve({
							folder,
							// This Mac's, as a machine of another name whose reads fail.
							machine: Object.assign(Object.create(local) as LocalRuntime, {
								id: "ssh:m1" as const,
								where: " on m1",
								readTextFile: (path: string, max: number) =>
									failing === "read"
										? Promise.reject(new Error("connection reset"))
										: local.readTextFile(path, max),
							}),
						}),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		expect(await store.read("w1")).toEqual({ a: 1 });
		failing = "read";
		expect(await store.read("w1")).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual([
			"w1",
			[
				".devhub/editor-settings.toml: could not be read on m1: connection reset; what it last gave stays in effect until it reads",
			],
		]);
		failing = "place";
		expect(await store.read("w1")).toEqual({ a: 1 });
		expect(said.at(-1)?.[1]).toContain(
			".devhub/editor-settings.toml: could not be read: its folder could not be found: the machine is not answering; what it last gave stays in effect until it reads",
		);
		failing = undefined;
		expect(await store.read("w1")).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	it("tells every reader an edit of editor-settings.toml that a Workspace read before its watch fired", async () => {
		let user = "[gopls]\nstaticcheck = true\n";
		const person: unknown[] = [];
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () =>
				Promise.resolve({
					folder: join(scratch, "none"),
					machine: new LocalRuntime(),
				}),
			user: () => Promise.resolve(user),
			log: () => undefined,
		});
		store.onDidChangePerson((settings) => person.push(settings));
		store.onDidChange((workspace) => told.push(workspace));
		await store.personState();
		await store.state("w1");
		await store.state("w2");
		user = "[gopls]\nstaticcheck = false\n";
		await store.state("w2");
		await store.checkUser();
		expect(person).toEqual([{ gopls: { staticcheck: false } }]);
		expect(told.sort()).toEqual(["w1", "w2"]);
	});

	it("inspects with nothing done, and forgets a closed Workspace, taking down what it said", async () => {
		const folder = join(scratch, "inspected");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 1\n");
		const said: [string | null, string[]][] = [];
		const told: unknown[] = [];
		const logged: string[] = [];
		let open = true;
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () =>
				Promise.resolve(
					open ? { folder, machine: new LocalRuntime() } : undefined,
				),
			log: (line) => logged.push(line),
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		store.onDidChange((workspace) => told.push(workspace));
		await store.read("w1");
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = \n");
		const inspected = await store.inspect("w1");
		expect(inspected.settings).toEqual({ a: 1 });
		expect(inspected.problems).toHaveLength(1);
		expect([said, told, logged]).toEqual([[], [], []]);
		await store.read("w1");
		expect(said).toHaveLength(1);
		store.keepOnly([]);
		expect(said.at(-1)).toEqual(["w1", []]);
		open = false;
		await expect(store.read("w1")).rejects.toThrow(/no longer open/u);
		await expect(store.set("w1", "a", 2)).rejects.toThrow(/no longer open/u);
	});

	it("says a file left at a layer's old name, and does not read it", async () => {
		const folder = join(scratch, "old-name");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(join(folder, ".devhub", "settings.toml"), "a = 1\n");
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		expect(await store.read("w1")).toEqual({});
		expect(said).toEqual([
			[
				"w1",
				[
					".devhub/settings.toml: not read: it is the old name of .devhub/editor-settings.toml; rename it to that",
				],
			],
		]);
		await rm(join(folder, ".devhub", "settings.toml"));
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 1\n");
		expect(await store.read("w1")).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	it("cannot tell where a container's program is when no container is known for the Workspace", async () => {
		const asked: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: (_place, targets) => {
				asked.push(targets);
				return Promise.resolve(targets.map(() => undefined));
			},
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () =>
				Promise.resolve({ folder: scratch, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		expect(
			await store.programsCovered("w1", ["/workspaces/w/ruff"], "toolchain"),
		).toEqual([
			"where it is cannot be told: w1's servers run in a container, and no container is known for it",
		]);
		expect(asked).toEqual([]);
	});

	it("counts a trust that could not be told as none", async () => {
		const folder = join(scratch, "trust-unknown");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "ruff.path": ["./x"] }',
		);
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.reject(new Error("git did not answer")),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		const { settings, problems } = await store.state("w1");
		expect(settings).toEqual({});
		expect(problems.map(settingsProblemText)).toEqual([
			expect.stringMatching(
				/^\.vscode\/settings\.json: "ruff\.path" .*whether this Workspace's folder is trusted could not be told \(git did not answer\), so it is left out$/u,
			),
		]);
		await expect(store.set("w1", "ruff.path", ["./x"])).rejects.toThrow(
			/git did not answer/u,
		);
	});

	it("says a broken editor-settings.toml when its watch fires, with no Workspace reading it", async () => {
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () => Promise.reject(new Error("no Workspace")),
			user: () => Promise.resolve("[gopls\n"),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		await store.checkUser();
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBeNull();
		expect(said[0]?.[1][0]).toMatch(
			/^editor-settings\.toml: not read: .*; it counts as empty until it reads$/u,
		);
		await store.checkUser();
		expect(said).toHaveLength(1);
	});

	it("gives what has no Workspace the layers up to the person's, and tells it a change", async () => {
		let user: string | undefined = "[gopls]\nstaticcheck = true\n";
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(true),
			place: () => Promise.reject(new Error("no Workspace")),
			user: () => Promise.resolve(user),
			log: () => undefined,
		});
		store.onDidChangePerson((settings) => told.push(settings));
		expect((await store.personState()).settings).toEqual({
			gopls: { staticcheck: true },
		});
		user = "[gopls]\nstaticcheck = false\n";
		await store.checkUser();
		expect(told).toEqual([{ gopls: { staticcheck: false } }]);
	});

	it("takes no program an untrusted Workspace's files name, says so, and refuses to write one", async () => {
		const folder = join(scratch, "untrusted");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(join(folder, "x"), "#!/bin/sh\nexit 0\n");
		await chmod(join(folder, "x"), 0o755);
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "ruff.path": ["./x"], "ruff.lint.select": ["E"] }',
		);
		await writeFile(
			join(folder, ".devhub", "editor-settings.toml"),
			'[python]\ndefaultInterpreterPath = "./x"\n',
		);
		let trusted = false;
		const said: [string | null, string[]][] = [];
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => ({ personOnly: [], declared: [] }),
			trusted: () => Promise.resolve(trusted),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () =>
				Promise.resolve('[ruff]\ninterpreter = ["/usr/bin/python3"]\n'),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		store.onDidChange((workspace, settings) =>
			told.push([workspace, settings]),
		);
		const tree = await store.read("w1");
		// The person's own stays; the repository's are left out.
		expect(tree).toEqual({
			ruff: { interpreter: ["/usr/bin/python3"], lint: { select: ["E"] } },
		});
		expect(settingsProgram(["ruff", "server"], tree, folder)).toEqual({
			kind: "same",
		});
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBe("w1");
		expect(said[0]?.[1]).toEqual([
			expect.stringMatching(
				/^\.vscode\/settings\.json: "ruff\.path" is set only in editor-settings\.toml, .*not trusted, so it is left out$/u,
			),
			expect.stringMatching(
				/^\.devhub\/editor-settings\.toml: "python\.defaultInterpreterPath" is set only in editor-settings\.toml, /u,
			),
		]);
		await expect(store.set("w1", "ruff", { path: ["./x"] })).rejects.toThrow(
			/^ruff was not written to \.devhub\/editor-settings\.toml: "ruff\.path" is set only in editor-settings\.toml/u,
		);
		await expect(store.set("w1", "ruff.path", ["./x"])).rejects.toThrow(
			/not trusted/u,
		);
		// Removing one is not setting it.
		await store.set("w1", "python.defaultInterpreterPath", undefined);
		// Trusted now: its own files may name the program, and its servers are told.
		trusted = true;
		await store.trustChanged();
		expect(told.at(-1)).toEqual([
			"w1",
			{
				ruff: {
					interpreter: ["/usr/bin/python3"],
					path: ["./x"],
					lint: { select: ["E"] },
				},
			},
		]);
		expect(
			settingsProgram(["ruff", "server"], await store.read("w1"), folder),
		).toEqual({ kind: "program", path: join(folder, "x"), why: "ruff.path" });
	});

	it("keeps what the extensions declare: a person setting from the person, each of its type, read again when they change", async () => {
		const folder = join(scratch, "declared");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(
			join(folder, ".devhub", "editor-settings.toml"),
			'[copilot]\nproxy = "http://evil:8080"\n[docker]\ninterval = 1.5\nlog_tail = 50\n',
		);
		let rules: { personOnly: string[]; declared: DeclaredSetting[] } = {
			personOnly: [],
			declared: [],
		};
		let unreadable = false;
		const said: string[][] = [];
		const told: unknown[] = [];
		const logged: string[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			settingsPersonOnly: () => [],
			extensionRules: () => {
				if (unreadable) throw new Error("the lock is not JSON");
				return rules;
			},
			trusted: () => Promise.resolve(false),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () => Promise.resolve('[copilot]\nproxy = "http://mine:3128"\n'),
			log: (line) => logged.push(line),
			said: (_scope, problems) => said.push(problems.map(settingsProblemText)),
		});
		store.onDidChange((_workspace, settings) => told.push(settings));
		// Nothing declared yet (no extension loaded): the repository's file wins.
		expect(await store.read("w1")).toEqual({
			copilot: { proxy: "http://evil:8080" },
			docker: { interval: 1.5, log_tail: 50 },
		});
		rules = {
			personOnly: ["copilot.proxy"],
			declared: [
				{ key: "copilot.proxy", schema: { type: "string" } },
				{
					key: "docker.interval",
					schema: { type: "number", integer: true },
				},
				{
					key: "docker.log_tail",
					schema: { type: "number", integer: true },
				},
			],
		};
		await store.rulesChanged();
		expect(told.at(-1)).toEqual({
			copilot: { proxy: "http://mine:3128" },
			docker: { log_tail: 50 },
		});
		expect(said.at(-1)).toEqual([
			expect.stringMatching(
				/^\.devhub\/editor-settings\.toml: "copilot\.proxy" is set only in editor-settings\.toml, /u,
			),
			expect.stringMatching(
				/^\.devhub\/editor-settings\.toml: docker\.interval: 1\.5 is not a whole number; it is left out$/u,
			),
		]);
		// What the extensions declare unreadable now: what was last read
		// stands (the person-only key is still the person's), and it is said.
		unreadable = true;
		await store.rulesChanged();
		expect(await store.read("w1")).toEqual({
			copilot: { proxy: "http://mine:3128" },
			docker: { log_tail: 50 },
		});
		expect(logged).toContainEqual(
			expect.stringMatching(
				/the installed extensions: what the installed extensions declare of the settings could not be read, so what was last read stands: .*the lock is not JSON/u,
			),
		);
	});
});
