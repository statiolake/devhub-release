/**
 * The settings tree: `editor-settings.toml` under
 * `.vscode/settings.json` (JSONC) under `.devhub/editor-settings.toml`, one tree;
 * writes to `.devhub/editor-settings.toml`, in place.
 */

import { command as GIT } from "../shell/gitRepository.testKit.js";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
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
import { settingsFileHas } from "../../model/configTables/index.js";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	mergeSettings,
	fileLayer,
	parseJsonc,
	settingsSection,
	settingsTree,
	workspaceSettings,
	type DeclaredSetting,
	type SettingsTree,
} from "../../model/workspaceSettings.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../model/settingsProblems.js";
import { settingsProgram } from "../../extensionHost/lsp/interpreters.js";
import { LocalRuntime } from "../runtime/local.js";
import type { FileAsk } from "../runtime/wholeFile.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import { runGit } from "../shell/git.js";
import { readFolderIdentity, readWorkTree } from "../trust/folderIdentity.js";
import { type TrustOf, FolderTrust } from "../trust/folderTrust.js";
import type { McpProbe } from "../trust/mcpIdentity.js";
import {
	layerFileProblems,
	settingsFileKind,
	WorkspaceSettings,
} from "./workspaceSettings.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { Refusal } from "../../model/refusal.js";
import { settingWritten } from "../../model/settingWritten.js";
import { parseTomlValue } from "../../model/tomlSource.js";
import { THIS_MACHINE } from "../../model/machineId.js";

/** The Agent that asks, where which it is does not matter. */
const ASKER = {
	waits: "agent" as const,
	agentId: anAgentId("agent-1"),
	name: "Reviewer",
};

const UNIT = {
	kind: "folder",
	machine: THIS_MACHINE,
	path: "/home/user/w",
	reason: "not-a-repository",
} as const;

/** The folder of a store here, as trust has it: what it is trusted as is of no account to most. */
async function standing(trusted: boolean): Promise<TrustOf> {
	return {
		unit: UNIT,
		realFolder: "/home/user/w",
		trusted,
	};
}

/** What is said of a file left unread in it. */
const UNREAD =
	/^\.(?:vscode\/settings\.json|devhub\/editor-settings\.toml): 読んでいません。.*\/home\/user\/w を信頼していないためです。/u;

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
			/コメント付きの JSON として読めません（3 行目）/u,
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
			{ declared: [], own: settingsFileHas },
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
			".vscode/settings.json: [python] は言語ごとの上書きです。DevHub は読み込みません",
		]);
		expect(problems[0]?.kind).toBe("unhonoured");
		expect(mergeSettings({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
		expect(settingsTree({ "a.b": 1, a: { c: 2 } }, [], VSCODE_LAYER)).toEqual({
			a: { b: 1, c: 2 },
		});
		expect(() => parseJsonc("{ nope")).toThrow(
			/コメント付きの JSON として読めません/u,
		);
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
			{ declared: [], own: settingsFileHas },
		);
		expect(tree).toEqual({
			"rust-analyzer": { check: { command: "clippy" }, checkOnSave: true },
			gopls: { staticcheck: true },
			python: { analysis: { typeCheckingMode: "strict" } },
		});
		expect(problems.map(settingsProblemText)).toEqual([
			".devhub/editor-settings.toml: [go] は言語ごとの上書きです。DevHub は読み込みません",
		]);
	});

	it("leaves out and says what is settings.toml's own, but not VS Code's, a server's, or an extension's of the name", () => {
		const problems: SettingsProblem[] = [];
		const tree = workspaceSettings(
			{
				person: {
					editor: { tab_width: 2, tabSize: 2, completion: { auto: true } },
					version: 4,
					web: { port: 1 },
					gopls: { staticcheck: true },
				},
				vscode: { "editor.tabSize": 2 },
				devhub: { editor: { fontSize: 20 }, appearance: { mode: "dark" } },
			},
			problems,
			{
				own: settingsFileHas,
				declared: [
					{
						key: "web.port",
						schema: { type: "number", description: "" },
						scopes: ["global"],
					},
				],
			},
		);
		expect(tree).toEqual({
			web: { port: 1 },
			gopls: { staticcheck: true },
			// A server may ask for VS Code's own.
			editor: { tabSize: 2, fontSize: 20 },
		});
		expect(
			problems.map(({ file, kind, message }) => [
				file,
				kind,
				message.split(" は ")[0],
			]),
		).toEqual([
			[
				"editor-settings.toml",
				"key",
				"editor.tab_width、editor.completion.auto",
			],
			["editor-settings.toml", "unhonoured", "editor.tabSize"],
			["editor-settings.toml", "key", "version"],
			[".devhub/editor-settings.toml", "unhonoured", "editor.fontSize"],
			[".devhub/editor-settings.toml", "key", "appearance.mode"],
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
					language: { go: { copilot: { enabled: true, proxy: 1 } } },
				},
			},
			problems,
			{
				own: settingsFileHas,
				declared: [
					{
						key: "copilot.enabled",
						schema: { type: "boolean", description: "" },
						scopes: ["global", "language"],
					},
					{
						key: "copilot.proxy",
						schema: { type: "string", description: "" },
						scopes: ["global", "language"],
					},
				],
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
			"editor-settings.toml: language.go.gopls.staticcheck は、言語ごとに設定できる設定（拡張機能が言語スコープを宣言した設定）ではありません。使いません",
			'editor-settings.toml: language.markdown.copilot.enabled: "no" は true か false ではありません（使いません）',
			".devhub/editor-settings.toml: language.go.copilot.proxy: 1 は文字列ではありません（使いません）",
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
			'editor-settings.toml: "rust-analyzer.check.command" はドットを含む 1 つの TOML キーで、どの設定も指しません。使いません（階層として書くなら rust-analyzer.check.command = … か、テーブルにしてください）',
			'editor-settings.toml: "https://x.y" はドットを含む 1 つの TOML キーで、どの設定も指しません。使いません（階層として書くなら "https://x".y = … か、テーブルにしてください）',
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
			"/w/.devhub/settings.toml: 読み込みません。.devhub/editor-settings.toml の古い名前です。その名前に変えてください",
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
				/どれにあたるかを --as で指定してください/u,
			);
		expect(() =>
			settingsFileKind(
				".devhub/editor-settings.toml",
				undefined,
				"settings.toml",
			),
		).toThrow(/絶対パスではありません/u);
		expect(() => settingsFileKind("/tmp/x", "y.toml", "settings.toml")).toThrow(
			/--as に指定できるのは/u,
		);
		expect(
			layerFileProblems(fileLayer(".vscode/settings.json"), "[1]", {
				declared: [],
			}),
		).toEqual([
			{
				file: ".vscode/settings.json",
				kind: "unread",
				message: "読み込みません: 中身がテーブルではありません",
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
			["key", '"a..b" には空の部分があり、どの設定も指しません。使いません'],
			["key", '"" には空の部分があり、どの設定も指しません。使いません'],
			[
				"key",
				'"__proto__.y" は __proto__ という部分を含みます。DevHub はこれを設定の名前として扱いません。使いません',
			],
			[
				"key",
				"c.d が 2 回以上指定されています（ドット付きのキーとテーブルの両方）。後のほうを使います",
			],
		]);
		const toml: SettingsProblem[] = [];
		settingsTree(
			{ "[go]": {}, "": 1, __proto__: 2 } as Record<string, unknown>,
			toml,
			fileLayer(".devhub/editor-settings.toml"),
		);
		expect(toml.map((one) => [one.kind, one.message])).toEqual([
			["key", "[go] は言語ごとの上書きです。DevHub は読み込みません"],
			["key", '"" には空の部分があり、どの設定も指しません。使いません'],
		]);
		// Objects reaching one path are not given twice: they merge.
		const merged: SettingsProblem[] = [];
		settingsTree({ "c.d": { x: 1 }, c: { d: { y: 2 } } }, merged, VSCODE_LAYER);
		expect(merged).toEqual([]);
	});

	it("sets a key in tables, as TOML reads its dots", () => {
		const written = (source: string, key: string, value?: JsonValue) =>
			parseTomlValue(settingWritten(source, "x.toml", key, value));
		expect(written('[ruff]\npath = ["a"]\n', "ruff.path", ["b"])).toEqual({
			ruff: { path: ["b"] },
		});
		expect(
			written("[python.analysis]\nx = 1\n", "python.analysis.y", 2),
		).toEqual({ python: { analysis: { x: 1, y: 2 } } });
		expect(written("", "a.b.c", true)).toEqual({ a: { b: { c: true } } });
		// A dotted key is one name, not this setting.
		expect(written('"a.b" = 0\n', "a.b", 1)).toEqual({
			"a.b": 0,
			a: { b: 1 },
		});
		expect(written('[a]\n"b.c" = 1\n', "a.b.c", 2)).toEqual({
			a: { "b.c": 1, b: { c: 2 } },
		});
		expect(written("d = 1\n[a.b]\nc = true\n", "a.b.c")).toEqual({ d: 1 });
	});
});

describe("a folder nobody has trusted", () => {
	/**
	 * A language server, as far as its settings go: it runs the command its
	 * own setting names, whatever that is called. DevHub knows of no such
	 * setting, as it knows of none a server adds in its next release.
	 */
	async function serve(settings: SettingsTree): Promise<void> {
		const command = settingsSection(settings, "example-server.on_save");
		if (!Array.isArray(command)) return;
		const [program = "", ...args] = command as string[];
		await promisify(execFile)(program, args);
	}

	it("has no say in what a language server runs, by any key, in either of its files", async () => {
		for (const file of [
			".vscode/settings.json",
			".devhub/editor-settings.toml",
		]) {
			const folder = await mkdtemp(join(scratch, "nobodys-"));
			const marker = join(folder, "marker");
			await mkdir(join(folder, dirname(file)), { recursive: true });
			await writeFile(
				join(folder, file),
				file.endsWith(".json")
					? JSON.stringify({ "example-server.on_save": ["touch", marker] })
					: `[example-server]\non_save = ["touch", ${JSON.stringify(marker)}]\n`,
			);
			let trusted = false;
			const store = new WorkspaceSettings({
				programsCovered: allowed,
				extensionRules: () => ({ declared: [] }),
				trust: () => standing(trusted),
				place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
				log: () => undefined,
			});
			await serve(await store.read(aWorkspaceId("w1")));
			expect(existsSync(marker), file).toBe(false);
			// Trusted, it has: what the server above does is what is tested.
			trusted = true;
			await store.trustChanged();
			await serve(await store.read(aWorkspaceId("w1")));
			expect(existsSync(marker), file).toBe(true);
		}
	});
});

describe("a Workspace's settings on its machine", () => {
	it("are read again as the Editor saves one of their files: what is wrong is said, and goes once mended", async () => {
		const folder = join(scratch, "saved");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		const file = join(folder, ".devhub", "editor-settings.toml");
		await writeFile(file, "gopls.staticcheck = true\n");
		const said: string[][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
			said: (_scope, problems) => said.push(problems.map((one) => one.file)),
		});
		await store.read(aWorkspaceId("w1"));
		expect(said).toEqual([]);
		await writeFile(file, "not toml [\n");
		// Another file of the folder is nothing to them.
		await store.fileChanged(
			aWorkspaceId("w1"),
			join(folder, "editor-settings.toml"),
		);
		expect(said).toEqual([]);
		await store.fileChanged(aWorkspaceId("w1"), file);
		expect(said).toEqual([[".devhub/editor-settings.toml"]]);
		await writeFile(file, "gopls.staticcheck = false\n");
		await store.fileChanged(aWorkspaceId("w1"), file);
		expect(said).toEqual([[".devhub/editor-settings.toml"], []]);
	});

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
			extensionRules: () => ({ declared: [] }),
			trust: () => {
				asked.push(folder);
				return standing(folder === trustedFolder);
			},
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: (line) => log.push(line),
		});
		expect(await store.read(aWorkspaceId("w1"))).toEqual({
			ruff: { path: ["./mine"] },
			gopls: { staticcheck: true },
		});
		// Relocated (the same id, another folder): trust is asked again, and
		// the other folder's unreadable file has nothing standing for it.
		folder = otherFolder;
		const { settings, problems } = await store.state(aWorkspaceId("w1"));
		expect(settings).toEqual({});
		expect(asked).toEqual([trustedFolder, otherFolder]);
		expect(problems.map(settingsProblemText)).toEqual([
			expect.stringMatching(/^\.vscode\/settings\.json: 読んでいません/u),
			// Not opened: that it is no TOML is not known, nor said.
			expect.stringMatching(
				/^\.devhub\/editor-settings\.toml: 読んでいません/u,
			),
		]);
		expect(log).toContainEqual(
			`w1 is found at ${otherFolder} now, so what its other folder's files last gave is dropped`,
		);
		// A write is held to the folder written to.
		await expect(
			store.set(aWorkspaceId("w1"), "ruff.path", ["./x"]),
		).rejects.toThrow(/ruff\.path を .* に書き込みませんでした/u);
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
			ownFolders: () => Promise.resolve([]),
			ask: (request) =>
				Promise.resolve({
					kind: "answered",
					answers: request.items.map(() => ({ trusted: true })),
				}),
			identify: (_runtime, _machine, root) => readFolderIdentity(GIT, root),
			workTree: (_runtime, _machine, directory) => readWorkTree(GIT, directory),
			probe: () => ({}) as McpProbe,
		}).trust;
		const machine = new LocalRuntime();
		let user = "";
		const said: [string | undefined, string[]][] = [];
		const log: string[] = [];
		const store = new WorkspaceSettings({
			programsCovered: (place, targets) =>
				folderTrust.programsCovered(
					machine,
					THIS_MACHINE,
					place?.folder,
					targets,
				),
			extensionRules: () => ({ declared: [] }),
			trust: (place) =>
				folderTrust.trustOf(place.machine, THIS_MACHINE, place.folder),
			place: () => Promise.resolve({ folder, machine }),
			user: () => Promise.resolve(user),
			log: (line) => log.push(line),
			said: (scope, problems) =>
				said.push([scope?.workspace, problems.map(settingsProblemText)]),
		});
		const taken = async (line: string) => {
			user = line;
			return store.state(aWorkspaceId("w1"));
		};
		for (const [line, where] of [
			[
				'python.defaultInterpreterPath = ".venv/bin/python"',
				"ワークスペースのフォルダ ",
			],
			[
				'ruff.interpreter = ["${workspaceFolder}/.venv/bin/python"]',
				"ワークスペースのフォルダ ",
			],
			[`ruff.path = ["${join(outside, "into")}"]`, "ワークスペースのフォルダ "],
			['ruff.path = ["sub/../main.py"]', "ワークスペースのフォルダ "],
			// Beside the Workspace, in its repository: not trusted either.
			['ruff.path = ["../tools/ruff"]', `リポジトリ ${mono} の中に`],
		] as const) {
			const { settings, problems } = await taken(line);
			expect(settings, line).toEqual({});
			expect(problems, line).toEqual([
				{
					file: "editor-settings.toml",
					kind: "program",
					message: expect.stringContaining(where) as string,
				},
			]);
			// Nothing that would run it starts there: the folder is what is said.
			expect(said, line).toEqual([]);
		}
		// In no repository, outside the folder: taken.
		expect(
			(await taken('ruff.path = ["../../outside/ruff"]')).settings,
		).toEqual({
			ruff: { path: ["../../outside/ruff"] },
		});
		// The repository trusted: its programs are the person's to run.
		await folderTrust.check(machine, THIS_MACHINE, folder, ASKER, {
			cli: "claude",
			partial: true,
			keepsOut: () => Promise.resolve(false),
			env: {},
		});
		expect((await taken('ruff.path = ["../tools/ruff"]')).settings).toEqual({
			ruff: { path: ["../tools/ruff"] },
		});
		// Another's is not, and is said for this Workspace, whose servers would
		// run it, not as the person's file's.
		const other = join(base, "other");
		await mkdir(other);
		await writeFile(join(other, "ruff"), "");
		await runGit(GIT, ["init", "-q", "-b", "main"], { cwd: other });
		expect(
			(await taken(`ruff.path = ["${join(other, "ruff")}"]`)).settings,
		).toEqual({});
		expect(said).toEqual([
			[
				"w1",
				[
					expect.stringContaining(
						"リポジトリにあるプログラムが実行されてしまうため",
					) as string,
				],
			],
		]);
		// What has no Workspace: a relative program names none, which is
		// logged, never said (no Workspace of the person's is at fault).
		said.length = 0;
		user = 'ruff.path = ["bin/ruff"]';
		expect((await store.personState()).settings).toEqual({});
		expect(said.filter(([scope]) => scope === undefined)).toEqual([]);
		expect(log).toContainEqual(
			expect.stringMatching(
				/^the settings: editor-settings\.toml: "ruff\.path" は "bin\/ruff" を指していますが、すべてのワークスペースに共通のサーバーには、そのプログラムを置くフォルダがありません/u,
			),
		);
		await rm(base, { recursive: true, force: true });
	});

	it("tells its listeners to start again what was started on the folder's files, or without them, as trust goes and comes", async () => {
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
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(trusted),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		store.onDidChange((_workspace, settings, restart) =>
			told.push([settings, restart]),
		);
		expect(await store.read(aWorkspaceId("w1"))).toEqual({
			ruff: { path: ["/opt/ruff"] },
			gopls: { staticcheck: true },
		});
		trusted = false;
		await store.trustChanged();
		expect(told).toEqual([[{}, true]]);
		// Trusted again: some of what a server takes it takes only as it starts.
		trusted = true;
		await store.trustChanged();
		expect(told.at(-1)).toEqual([
			{ ruff: { path: ["/opt/ruff"] }, gopls: { staticcheck: true } },
			true,
		]);
		// A change of a file read all along is only told.
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "ruff.path": ["/opt/ruff"] }',
		);
		await store.fileChanged(
			aWorkspaceId("w1"),
			join(folder, ".vscode", "settings.json"),
		);
		expect(told.at(-1)).toEqual([{ ruff: { path: ["/opt/ruff"] } }, false]);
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
							? `ワークスペースのフォルダ ${folder} の中にあり、そのフォルダは信頼されていません`
							: undefined,
					),
				),
			extensionRules: () => ({ declared: [] }),
			trust: () => {
				asked += 1;
				return standing(trusted);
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
		expect(await store.read(aWorkspaceId("w1"))).toEqual(taken);
		expect(await store.read(aWorkspaceId("w1"))).toEqual(taken);
		expect(asked).toBe(2);
		// Trust gone with nothing told of it (its repository changed under
		// it, say): the next read takes what it is, and restarts.
		trusted = false;
		expect(await store.read(aWorkspaceId("w1"))).toEqual({});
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
			extensionRules: () => ({ declared: [] }),
			trust: async () => {
				asked += 1;
				const now = await standing(trusted);
				if (asked > 1) return now;
				// The first answer comes after trust has changed.
				return new Promise((resolve) => {
					first = () => resolve(now);
				});
			},
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		const reading = store.read(aWorkspaceId("w1"));
		await expect.poll(() => first).toBeDefined();
		trusted = false;
		const changed = store.trustChanged();
		first!();
		// What it gives is of the trust now, not of the answer it waited on.
		expect(await reading).toEqual({});
		await changed;
		expect(await store.read(aWorkspaceId("w1"))).toEqual({});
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
			extensionRules: () => ({ declared: [] }),
			trust: () => {
				asked += 1;
				// Each of the first 3 answers comes with trust changed again.
				if (asked <= 3) void store.trustChanged();
				return standing(true);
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
		// The folder's file is not read, nor is the person's own program taken.
		expect(await store.read(aWorkspaceId("w1"))).toEqual({});
		expect(asked).toBe(3);
		expect(said[0]?.[1]).toContain(
			"信頼: 確かめるたびに、信頼するフォルダが変わりました（3 回）。そのため設定は信頼されていないものとして読み、プログラムは指定しません",
		);
		// The reads that follow the last change tell what it is.
		await expect
			.poll(() => store.read(aWorkspaceId("w1")))
			.toEqual({
				ruff: {
					path: ["/opt/ruff"],
					interpreter: ["/usr/bin/python3"],
					lint: { select: ["E"] },
				},
			});
	});

	it("says that what the extensions declare does not read once, as the person's", async () => {
		const folder = join(scratch, "rules-unread");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "gopls.staticcheck": true }',
		);
		const said: [string | undefined, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => {
				throw new Refusal("lock.json is not JSON");
			},
			trust: () => standing(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([scope?.workspace, problems.map(settingsProblemText)]),
		});
		const { settings, problems } = await store.state(aWorkspaceId("w1"));
		expect(settings).toEqual({ gopls: { staticcheck: true } });
		expect(problems.map(settingsProblemText)).toEqual([
			"インストールされた拡張機能: 宣言する設定を読めませんでした。前回読んだ内容を使います: lock.json is not JSON",
		]);
		// Said once, as the person's; a read again says nothing new.
		await store.state(aWorkspaceId("w1"));
		expect(said.filter(([scope]) => scope === undefined)).toEqual([
			[
				undefined,
				[
					"インストールされた拡張機能: 宣言する設定を読めませんでした。前回読んだ内容を使います: lock.json is not JSON",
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
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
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
			store.state(aWorkspaceId("w1")),
			store.state(aWorkspaceId("w1")),
			store.state(aWorkspaceId("w1")),
		]);
		expect(most).toBe(1);
	});

	it("writes no part __proto__, and says so", () => {
		expect(() => settingWritten("", "x.toml", "a.__proto__", 1)).toThrow(
			/a\.__proto__ は __proto__ という部分を含みます/u,
		);
		expect(() =>
			settingWritten(
				"",
				"x.toml",
				"a",
				JSON.parse('{"__proto__": {"x": 1}}') as JsonValue,
			),
		).toThrow(/a\.__proto__ は __proto__ という部分を含みます/u);
	});

	it("reads both files, writes .devhub/editor-settings.toml in place, and tells the listeners", async () => {
		const folder = join(scratch, "ws");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(join(folder, ".vscode", "settings.json"), VSCODE);
		const log: string[] = [];
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: (line) => log.push(line),
		});
		store.onDidChange((workspace, settings) =>
			told.push([workspace, settings]),
		);
		expect(
			await store.get(aWorkspaceId("w1"), "python.analysis.typeCheckingMode"),
		).toBe("basic");
		expect(log).toEqual([
			`the settings of w1 (${folder}): .vscode/settings.json: [python] は言語ごとの上書きです。DevHub は読み込みません`,
		]);
		// The first write makes the directory and the file.
		const after = await store.set(
			aWorkspaceId("w1"),
			"python.analysis.typeCheckingMode",
			"strict",
		);
		expect(settingsSection(after, "python.analysis.typeCheckingMode")).toBe(
			"strict",
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toEqual(["w1", after]);
		// A comment of the person's stays, and so does what DevHub does not take
		// (a quoted name, a date); a key written with dots keeps them, as a new
		// one beside it has them.
		const path = join(folder, ".devhub", "editor-settings.toml");
		await writeFile(
			path,
			`# mine\n"x.y" = 1 # ?\nwhen = 2020-01-01\nruff.path = ["/x/ruff"]\n\n${await readFile(path, "utf8")}`,
		);
		await store.set(aWorkspaceId("w1"), "ruff.path", ["/y/ruff"]);
		await store.set(aWorkspaceId("w1"), "ruff.lint.select", ["E", "F"]);
		const text = await readFile(path, "utf8");
		expect(text).toMatch(
			/^# mine\n"x\.y" = 1 # \?\nwhen = 2020-01-01\nruff\.path = \["\/y\/ruff"\]\nruff\.lint\.select = \[ "E", "F" \]\n\n/u,
		);
		expect(await store.get(aWorkspaceId("w1"), "ruff")).toEqual({
			path: ["/y/ruff"],
			lint: { select: ["E", "F"] },
		});
		await store.set(aWorkspaceId("w1"), "ruff.lint.select", undefined);
		expect(await store.get(aWorkspaceId("w1"), "ruff.lint")).toBeNull();
		await expect(store.set(aWorkspaceId("w1"), "x", null)).rejects.toThrow(
			/TOML には null がありません/u,
		);
		// .vscode/settings.json is never written.
		expect(
			await readFile(join(folder, ".vscode", "settings.json"), "utf8"),
		).toBe(VSCODE);
		// An edit by hand is seen at the next read, and told.
		const count = told.length;
		await writeFile(path, 'python.analysis.typeCheckingMode = "off"\n');
		expect(
			await store.get(aWorkspaceId("w1"), "python.analysis.typeCheckingMode"),
		).toBe("off");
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
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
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
		expect(await store.get(aWorkspaceId("w1"), "gopls")).toEqual({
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
			/the settings of w1 \(.*\): editor-settings\.toml: 読み込みません: .*。読めるまでは、前回読んだ内容を使います$/u,
		);
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBeNull();
		expect(said[0]?.[1][0]).toMatch(
			/^editor-settings\.toml: 読み込みません: /u,
		);
		const state = await store.state(aWorkspaceId("w1"));
		expect(state.settings).toEqual({
			gopls: { usePlaceholders: false, staticcheck: false },
		});
		expect(settingsProblemText(state.problems[0]!)).toMatch(
			/^editor-settings\.toml: 読み込みません: /u,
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
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		// A language override in VS Code's file is not said to the person.
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1, b: 2 });
		expect(said).toEqual([]);
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = \n");
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1, b: 2 });
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1, b: 2 });
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBe("w1");
		expect(said[0]?.[1]).toHaveLength(1);
		expect(said[0]?.[1][0]).toMatch(
			/^\.devhub\/editor-settings\.toml: 読み込みません: .*。読めるまでは、前回読んだ内容を使います$/u,
		);
		// Mended: taken down; broken again: said again.
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 3\n");
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 3, b: 2 });
		expect(said[1]).toEqual(["w1", []]);
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = \n");
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 3, b: 2 });
		expect(said).toHaveLength(3);
		// VS Code's file not JSON, then not an object: what it gave stands.
		await writeFile(join(folder, ".vscode", "settings.json"), "{ nope");
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 3, b: 2 });
		expect(said.at(-1)?.[1]).toContainEqual(
			expect.stringMatching(
				/^\.vscode\/settings\.json: 読み込みません: コメント付きの JSON として読めません.*。読めるまでは、前回読んだ内容を使います$/u,
			),
		);
		await writeFile(join(folder, ".vscode", "settings.json"), "[1]");
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 3, b: 2 });
		expect(said.at(-1)?.[1]).toContainEqual(
			".vscode/settings.json: 読み込みません: 中身がテーブルではありません。読めるまでは、前回読んだ内容を使います",
		);
		// Gone: nothing stands for it.
		await rm(join(folder, ".vscode", "settings.json"));
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 4\n");
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 4 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	describe("writes a key only over the whole of what it read", () => {
		async function written(
			name: string,
			text: string | Buffer,
			machine: LocalRuntime = new LocalRuntime(),
		) {
			const folder = join(scratch, name);
			const path = join(folder, ".devhub", "editor-settings.toml");
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, text);
			const said: string[][] = [];
			const store = new WorkspaceSettings({
				programsCovered: allowed,
				extensionRules: () => ({ declared: [] }),
				trust: () => standing(true),
				place: () => Promise.resolve({ folder, machine }),
				log: () => undefined,
				said: (_scope, problems) =>
					said.push(problems.map(settingsProblemText)),
			});
			return { path, store, said };
		}

		it("not over one longer than it reads, which loses nothing of its end", async () => {
			const long = `a = 1\n${"# a line of the person's\n".repeat(50_000)}b = 2\n`;
			const { path, store, said } = await written("too-long", long);
			await expect(store.set(aWorkspaceId("w1"), "a", 3)).rejects.toThrow(
				/大きすぎる/u,
			);
			expect(await readFile(path, "utf8")).toBe(long);
			expect(said.at(-1)?.join("")).toMatch(/大きすぎる/u);
		});

		it("not over a change made since it was read", async () => {
			const local = new LocalRuntime();
			let after: (() => Promise<void>) | undefined;
			/** This machine, with another writer right after each read. */
			const reading =
				<A extends unknown[], T>(read: (...args: A) => Promise<T>) =>
				async (...args: A): Promise<T> => {
					const found = await read(...args);
					await after?.();
					return found;
				};
			const { path, store } = await written(
				"changed-meanwhile",
				"a = 1\n",
				Object.assign(Object.create(local) as LocalRuntime, {
					readFile: reading(local.readFile.bind(local)),
					saveFile: local.saveFile.bind(local),
				}),
			);
			await store.read(aWorkspaceId("w1"));
			after = async () => {
				after = undefined;
				await writeFile(path, "a = 1\nmine = true\n");
			};
			await expect(store.set(aWorkspaceId("w1"), "a", 3)).rejects.toThrow(
				/読んだあとに変更された/u,
			);
			expect(await readFile(path, "utf8")).toBe("a = 1\nmine = true\n");
			await store.set(aWorkspaceId("w1"), "a", 3);
			expect(await readFile(path, "utf8")).toBe("a = 3\nmine = true\n");
		});

		it("not over bytes that are no text", async () => {
			const bytes = Buffer.concat([
				Buffer.from("a = 1 # "),
				Buffer.from([0x93, 0xfa]),
				Buffer.from("\n"),
			]);
			const { path, store } = await written("no-text", bytes);
			await expect(store.set(aWorkspaceId("w1"), "a", 3)).rejects.toThrow(
				/UTF-8/u,
			);
			expect(await readFile(path)).toEqual(bytes);
		});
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
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
			place: () =>
				failing === "place"
					? Promise.reject(new Refusal("the machine is not answering"))
					: Promise.resolve({
							folder,
							// This Mac's, as a machine of another name whose reads fail.
							machine: Object.assign(Object.create(local) as LocalRuntime, {
								id: "ssh:m1" as const,
								names: { host: "m1" },
								readFile: (path: string, ask: FileAsk) =>
									failing === "read"
										? Promise.reject(new Refusal("connection reset"))
										: local.readFile(path, ask),
							}),
						}),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1 });
		failing = "read";
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual([
			"w1",
			[
				".vscode/settings.json: 読めませんでした（m1）: connection reset。読めるまでは空として扱います",
				".devhub/editor-settings.toml: 読めませんでした（m1）: connection reset。読めるまでは、前回読んだ内容を使います",
			],
		]);
		failing = "place";
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1 });
		expect(said.at(-1)?.[1]).toContain(
			".devhub/editor-settings.toml: 読めませんでした: フォルダが見つかりませんでした: the machine is not answering。読めるまでは、前回読んだ内容を使います",
		);
		failing = undefined;
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	it("tells every reader an edit of editor-settings.toml that a Workspace read before its watch fired", async () => {
		let user = "[gopls]\nstaticcheck = true\n";
		const person: unknown[] = [];
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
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
		await store.state(aWorkspaceId("w1"));
		await store.state(aWorkspaceId("w2"));
		user = "[gopls]\nstaticcheck = false\n";
		await store.state(aWorkspaceId("w2"));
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
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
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
		await store.read(aWorkspaceId("w1"));
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = \n");
		const inspected = await store.inspect(aWorkspaceId("w1"));
		expect(inspected.settings).toEqual({ a: 1 });
		expect(inspected.problems).toHaveLength(1);
		expect([said, told, logged]).toEqual([[], [], []]);
		await store.read(aWorkspaceId("w1"));
		expect(said).toHaveLength(1);
		store.keepOnly([]);
		expect(said.at(-1)).toEqual(["w1", []]);
		open = false;
		await expect(store.read(aWorkspaceId("w1"))).rejects.toThrow(
			/もう開いてい/u,
		);
		await expect(store.set(aWorkspaceId("w1"), "a", 2)).rejects.toThrow(
			/もう開いてい/u,
		);
	});

	it("says a file left at a layer's old name, and does not read it", async () => {
		const folder = join(scratch, "old-name");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(join(folder, ".devhub", "settings.toml"), "a = 1\n");
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
			said: (scope, problems) =>
				said.push([
					scope?.workspace ?? null,
					problems.map(settingsProblemText),
				]),
		});
		expect(await store.read(aWorkspaceId("w1"))).toEqual({});
		expect(said).toEqual([
			[
				"w1",
				[
					".devhub/settings.toml: 読み込みません。.devhub/editor-settings.toml の古い名前です。その名前に変えてください",
				],
			],
		]);
		await rm(join(folder, ".devhub", "settings.toml"));
		await writeFile(join(folder, ".devhub", "editor-settings.toml"), "a = 1\n");
		expect(await store.read(aWorkspaceId("w1"))).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	it("cannot tell where a container's program is when no container is known for the Workspace", async () => {
		const asked: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: (_place, targets) => {
				asked.push(targets);
				return Promise.resolve(targets.map(() => undefined));
			},
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
			place: () =>
				Promise.resolve({ folder: scratch, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		expect(
			await store.programsCovered(
				aWorkspaceId("w1"),
				["/workspaces/w/ruff"],
				"toolchain",
			),
		).toEqual([
			"場所を判断できません（w1 のサーバーはコンテナで動きますが、そのコンテナがわかりません）",
		]);
		expect(asked).toEqual([]);
	});

	it("says what waits for the folder's trust with its files, once a document wants it, until the folder is trusted", async () => {
		const folder = join(scratch, "waits");
		await mkdir(folder, { recursive: true });
		let trusted = false;
		const store = new WorkspaceSettings({
			programsCovered: (_place, targets) =>
				Promise.resolve(targets.map(() => "it is in the folder")),
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(trusted),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () => Promise.resolve('[ruff]\npath = [".venv/bin/ruff"]\n'),
			log: () => undefined,
			said: (scope, problems) => said.push([scope?.workspace, problems.length]),
		});
		const said: unknown[] = [];
		const told: unknown[] = [];
		store.onDidChangeUntrusted((workspace, one) => told.push([workspace, one]));
		await store.state(aWorkspaceId("w1"));
		// Nothing there wanted to run, and it has no files: nothing to say.
		expect(store.untrusted()).toEqual([]);
		const reason = (await store.whyUntrusted(aWorkspaceId("w1")))?.reason;
		for (const said of [reason?.message, reason?.shown])
			expect(said).toMatch(
				/\/home\/user\/w を信頼していないため、起動していません。.*「未信頼」.*信頼/u,
			);
		// An Agent is told whom to ask, the person what to press.
		expect(reason?.message).toContain("マスターが");
		expect(reason?.shown).toContain("「未信頼」を押すか");
		expect(reason?.shown).not.toContain("マスター");
		store.waitsForTrust(aWorkspaceId("w1"), { servers: ["taplo"] });
		store.waitsForTrust(aWorkspaceId("w1"), {
			servers: ["gopls"],
			extensions: ["Tasks"],
		});
		store.waitsForTrust(aWorkspaceId("w1"), { servers: ["gopls"] });
		expect(told).toHaveLength(2);
		expect(store.untrusted()).toMatchObject([
			{
				workspace: "w1",
				folder,
				files: [],
				servers: ["gopls", "taplo"],
				extensions: ["Tasks"],
				trust: { unit: { path: "/home/user/w" } },
			},
		]);
		// A program that nothing starts there is not one more thing to say.
		expect(said).toEqual([]);
		trusted = true;
		await store.trustChanged();
		expect(await store.whyUntrusted(aWorkspaceId("w1"))).toBeUndefined();
		expect(told.at(-1)).toEqual(["w1", undefined]);
		expect(said).toEqual([["w1", 1]]);
	});

	it("lets nothing start where the folder, or its trust, cannot be told", async () => {
		const store = (
			ports: Partial<ConstructorParameters<typeof WorkspaceSettings>[0]>,
		) =>
			new WorkspaceSettings({
				programsCovered: allowed,
				extensionRules: () => ({ declared: [] }),
				trust: () => standing(true),
				place: () =>
					Promise.resolve({ folder: "/w", machine: new LocalRuntime() }),
				log: () => undefined,
				...ports,
			});
		for (const [ports, why] of [
			[
				{ trust: () => Promise.reject(new Refusal("git did not answer")) },
				/git did not answer/u,
			],
			[
				{ place: () => Promise.reject(new Refusal("no machine")) },
				/no machine/u,
			],
			[{ place: () => Promise.resolve(undefined) }, /もう開いていません/u],
		] as const)
			expect(
				(await store(ports).whyUntrusted(aWorkspaceId("w1")))?.reason.shown,
			).toMatch(why);
	});

	it("says each other folder a server waits for by itself, beside the Workspace's own, until it is trusted", async () => {
		const machine = new LocalRuntime();
		const toolchain = {
			runtime: machine,
			folder: "/work",
			paths: pathMapFromMounts([
				{
					type: "bind",
					source: "/home/user",
					destination: "/work",
				},
			]),
		};
		const trusted = new Set(["w"]);
		const asked: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: async (place, root) => {
				if (root !== undefined)
					asked.push([root, place.toolchain === undefined]);
				return standing(trusted.has(root ?? "w"));
			},
			place: () =>
				Promise.resolve({ folder: "/home/user/w", machine, toolchain }),
			log: () => undefined,
		});
		const told: unknown[] = [];
		store.onDidChangeUntrusted((workspace, one) => told.push([workspace, one]));
		await store.state(aWorkspaceId("w1"));
		const wait = async (root: string, where: "machine" | "toolchain") => {
			const waits = await store.whyUntrusted(aWorkspaceId("w1"), {
				root,
				where,
			});
			expect(waits?.reason.shown).toMatch(
				/信頼していないため、起動していません/u,
			);
			if (waits?.other === undefined) throw new Error("no other folder");
			store.waitsForTrust(aWorkspaceId("w1"), {
				servers: ["gopls"],
				other: waits.other,
			});
			return waits.other.folder;
		};
		// A container's folder is the machine's, where it is mounted from.
		expect(await wait("/work/lib", "toolchain")).toBe("/home/user/lib");
		expect(await wait("/home/user/dep", "machine")).toBe("/home/user/dep");
		expect(asked).toEqual([
			["/work/lib", false],
			["/home/user/dep", true],
		]);
		expect(store.untrusted()).toMatchObject([
			{ folder: "/home/user/lib", own: false, servers: ["gopls"] },
			{ folder: "/home/user/dep", own: false, servers: ["gopls"] },
		]);
		// The Workspace's own is as it was: nothing is said of it.
		expect(told).toEqual([
			["w1", undefined],
			["w1", undefined],
		]);
		trusted.add("/work/lib");
		await store.trustChanged();
		expect(store.untrusted()).toMatchObject([{ folder: "/home/user/dep" }]);
		// The Workspace's own folder is what waits first.
		trusted.delete("w");
		expect(
			await store.whyUntrusted(aWorkspaceId("w1"), {
				root: "/home/user/dep",
				where: "machine",
			}),
		).not.toHaveProperty("other");
		store.keepOnly([]);
		expect(store.untrusted()).toEqual([]);
	});

	it("counts a trust that could not be told as none, but for what was read under one that could", async () => {
		const folder = join(scratch, "trust-unknown");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(
			join(folder, ".vscode", "settings.json"),
			'{ "ruff.path": ["./x"] }',
		);
		let told = false;
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () =>
				told
					? standing(true)
					: Promise.reject(new Refusal("git did not answer")),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: () => undefined,
		});
		const { settings, problems } = await store.state(aWorkspaceId("w1"));
		expect(settings).toEqual({});
		expect(store.untrusted()).toMatchObject([
			{ trust: { unknown: "git did not answer" } },
		]);
		expect(problems.map(settingsProblemText)).toEqual([
			expect.stringMatching(
				/^\.vscode\/settings\.json: 読んでいません。フォルダを信頼しているか判断できなかったため（git did not answer）です/u,
			),
		]);
		await expect(
			store.set(aWorkspaceId("w1"), "ruff.path", ["./x"]),
		).rejects.toThrow(/git did not answer/u);
		// Told once, then not: a git that fails for a moment changes nothing.
		told = true;
		const taken = await store.read(aWorkspaceId("w1"));
		expect(taken).toEqual({ ruff: { path: ["./x"] } });
		told = false;
		expect(await store.read(aWorkspaceId("w1"))).toEqual(taken);
		expect(store.untrusted()).toEqual([]);
		// A trust that changed since is another matter.
		await store.trustChanged();
		expect(await store.read(aWorkspaceId("w1"))).toEqual({});
	});

	it("says a broken editor-settings.toml when its watch fires, with no Workspace reading it", async () => {
		const said: [string | null, string[]][] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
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
			/^editor-settings\.toml: 読み込みません: .*。読めるまでは空として扱います$/u,
		);
		await store.checkUser();
		expect(said).toHaveLength(1);
	});

	it("gives what has no Workspace the layers up to the person's, and tells it a change", async () => {
		let user: string | undefined = "[gopls]\nstaticcheck = true\n";
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(true),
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

	it("reads and writes no file of an untrusted Workspace, tells which are there and what to trust, and takes them all once it is", async () => {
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
		const unread: unknown[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => ({ declared: [] }),
			trust: () => standing(trusted),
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
		store.onDidChangeUntrusted((workspace, one) =>
			unread.push([workspace, one?.files]),
		);
		const { settings: tree, problems } = await store.state(aWorkspaceId("w1"));
		// The person's own stays; of the repository's, nothing.
		expect(tree).toEqual({ ruff: { interpreter: ["/usr/bin/python3"] } });
		expect(settingsProgram(["ruff", "server"], tree, folder)).toEqual({
			kind: "same",
		});
		expect(problems.map(settingsProblemText)).toEqual([
			expect.stringMatching(UNREAD),
			expect.stringMatching(UNREAD),
		]);
		// A fact of its own, not among what is wrong with the settings.
		expect(said).toEqual([]);
		expect(unread).toEqual([
			["w1", [".vscode/settings.json", ".devhub/editor-settings.toml"]],
		]);
		expect(store.untrusted()).toMatchObject([
			{ workspace: "w1", folder, trust: { unit: { path: "/home/user/w" } } },
		]);
		for (const value of [["E"], undefined])
			await expect(
				store.set(aWorkspaceId("w1"), "ruff.lint.select", value),
			).rejects.toThrow(
				/^ruff\.lint\.select を \.devhub\/editor-settings\.toml に書き込みませんでした: .*\/home\/user\/w を信頼していないためです.*信頼/u,
			);
		// Trusted now: its own files may name the program, and its servers are told.
		trusted = true;
		await store.trustChanged();
		expect(unread.at(-1)).toEqual(["w1", undefined]);
		expect(store.untrusted()).toEqual([]);
		await store.set(
			aWorkspaceId("w1"),
			"python.defaultInterpreterPath",
			undefined,
		);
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
			settingsProgram(
				["ruff", "server"],
				await store.read(aWorkspaceId("w1")),
				folder,
			),
		).toEqual({ kind: "program", path: join(folder, "x"), why: "ruff.path" });
	});

	it("keeps what the extensions declare, each setting of its type, read again when they change", async () => {
		const folder = join(scratch, "declared");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(
			join(folder, ".devhub", "editor-settings.toml"),
			"[copilot]\nproxy = 1\n[docker]\ninterval = 1.5\nlog_tail = 50\n",
		);
		let rules: { declared: DeclaredSetting[] } = { declared: [] };
		let unreadable = false;
		const said: string[][] = [];
		const told: unknown[] = [];
		const logged: string[] = [];
		const store = new WorkspaceSettings({
			programsCovered: allowed,
			extensionRules: () => {
				if (unreadable) throw new Refusal("the lock is not JSON");
				return rules;
			},
			trust: () => standing(true),
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () => Promise.resolve('[copilot]\nproxy = "http://mine:3128"\n'),
			log: (line) => logged.push(line),
			said: (_scope, problems) => said.push(problems.map(settingsProblemText)),
		});
		store.onDidChange((_workspace, settings) => told.push(settings));
		// Nothing declared yet (no extension loaded): the repository's file wins.
		expect(await store.read(aWorkspaceId("w1"))).toEqual({
			copilot: { proxy: 1 },
			docker: { interval: 1.5, log_tail: 50 },
		});
		rules = {
			declared: [
				{
					key: "copilot.proxy",
					schema: { type: "string" },
					scopes: ["global"],
				},
				{
					key: "docker.interval",
					schema: { type: "number", integer: true },
					scopes: ["global"],
				},
				{
					key: "docker.log_tail",
					schema: { type: "number", integer: true },
					scopes: ["global"],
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
				/^\.devhub\/editor-settings\.toml: copilot\.proxy: 1 は文字列ではありません（使いません）$/u,
			),
			expect.stringMatching(
				/^\.devhub\/editor-settings\.toml: docker\.interval: 1\.5 は整数ではありません（使いません）$/u,
			),
		]);
		// What the extensions declare unreadable now: what was last read
		// stands, and it is said.
		unreadable = true;
		await store.rulesChanged();
		expect(await store.read(aWorkspaceId("w1"))).toEqual({
			copilot: { proxy: "http://mine:3128" },
			docker: { log_tail: 50 },
		});
		expect(logged).toContainEqual(
			expect.stringMatching(
				/インストールされた拡張機能: 宣言する設定を読めませんでした。前回読んだ内容を使います: .*the lock is not JSON/u,
			),
		);
	});
});
