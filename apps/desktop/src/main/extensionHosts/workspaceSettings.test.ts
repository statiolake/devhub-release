import { ASKER, aTrustStart, trustsAll } from "../trust/folderTrust.testKit.js";
import { command as GIT } from "../shell/gitRepository.testKit.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import {
	chmod,
	mkdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { settingsFileHas } from "../../model/configTables/index.js";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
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
	type SaidScope,
	settingsFileKind,
	WorkspaceSettings,
} from "./workspaceSettings.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { Refusal } from "../../model/refusal.js";
import { settingWritten } from "../../model/settingWritten.js";
import { parseTomlValue } from "../../model/tomlSource.js";
import { loneFolder } from "../../model/trust.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const W1 = aWorkspaceId("w1");
const W2 = aWorkspaceId("w2");

const VSCODE_FILE = ".vscode/settings.json";
const DEVHUB_FILE = ".devhub/editor-settings.toml";

async function put(folder: string, file: string, text: string): Promise<void> {
	const path = join(folder, file);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text);
}

/** Every Workspace's files in `folder` on this machine. */
const at = (folder: string) => () =>
	Promise.resolve({ folder, machine: new LocalRuntime() });

/** Whose the problems are (`null`: the person's), and what each says. */
type Said = [string | null, string[]];
const into =
	(said: Said[]) =>
	(scope: SaidScope, problems: readonly SettingsProblem[]): void => {
		said.push([scope?.workspaceId ?? null, problems.map(settingsProblemText)]);
	};

/** The settings of trusted folders that lock nothing, but for what is `given`. */
function settingsStore(
	given: Partial<ConstructorParameters<typeof WorkspaceSettings>[0]> &
		Pick<ConstructorParameters<typeof WorkspaceSettings>[0], "place">,
) {
	return new WorkspaceSettings({
		programsCovered: allowed,
		extensionRules: () => ({ declared: [] }),
		trust: () => standing(true),
		log: () => undefined,
		...given,
	});
}

const UNIT = loneFolder("/home/user/w");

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
	scratch = makeTempDir("devhub-wss-");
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
		// Objects reaching one path.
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
			const folder = makeTempDir("nobodys-");
			const marker = join(folder, "marker");
			await mkdir(join(folder, dirname(file)), { recursive: true });
			await writeFile(
				join(folder, file),
				file.endsWith(".json")
					? JSON.stringify({ "example-server.on_save": ["touch", marker] })
					: `[example-server]\non_save = ["touch", ${JSON.stringify(marker)}]\n`,
			);
			let trusted = false;
			const store = settingsStore({
				trust: () => standing(trusted),
				place: at(folder),
			});
			await serve(await store.read(W1));
			expect(existsSync(marker), file).toBe(false);
			// Trusted, it runs: what is held above is the trust.
			trusted = true;
			await store.trustChanged();
			await serve(await store.read(W1));
			expect(existsSync(marker), file).toBe(true);
		}
	});
});

describe("a Workspace's settings on its machine", () => {
	it("are read again as the Editor saves one of their files: what is wrong is said, and goes once mended", async () => {
		const folder = join(scratch, "saved");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		const file = join(folder, DEVHUB_FILE);
		await writeFile(file, "gopls.staticcheck = true\n");
		const said: string[][] = [];
		const store = settingsStore({
			place: at(folder),
			said: (_scope, problems) => said.push(problems.map((one) => one.file)),
		});
		await store.read(W1);
		expect(said).toEqual([]);
		await writeFile(file, "not toml [\n");
		// Another file of the folder is nothing to them.
		await store.fileChanged(W1, join(folder, "editor-settings.toml"));
		expect(said).toEqual([]);
		await store.fileChanged(W1, file);
		expect(said).toEqual([[".devhub/editor-settings.toml"]]);
		await writeFile(file, "gopls.staticcheck = false\n");
		await store.fileChanged(W1, file);
		expect(said).toEqual([[".devhub/editor-settings.toml"], []]);
	});

	it("keeps nothing of a folder the Workspace is no longer at: not its trust, not its files' last good", async () => {
		const trustedFolder = join(scratch, "relocate-trusted");
		const otherFolder = join(scratch, "relocate-other");
		for (const folder of [trustedFolder, otherFolder]) {
			await put(
				folder,
				VSCODE_FILE,
				`{ "ruff.path": ["./${folder === trustedFolder ? "mine" : "evil"}"] }`,
			);
		}
		await put(trustedFolder, DEVHUB_FILE, "gopls.staticcheck = true\n");
		await put(otherFolder, DEVHUB_FILE, "not toml [\n");
		let folder = trustedFolder;
		const asked: string[] = [];
		const log: string[] = [];
		const store = settingsStore({
			trust: () => {
				asked.push(folder);
				return standing(folder === trustedFolder);
			},
			place: () => at(folder)(),
			log: (line) => log.push(line),
		});
		expect(await store.read(W1)).toEqual({
			ruff: { path: ["./mine"] },
			gopls: { staticcheck: true },
		});
		// Relocated: the same id, another folder.
		folder = otherFolder;
		const { settings, problems } = await store.state(W1);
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
		await expect(store.set(W1, "ruff.path", ["./x"])).rejects.toThrow(
			/ruff\.path を .* に書き込みませんでした/u,
		);
	});

	it("takes a program setting naming a program in an untrusted folder or repository from no layer, the person's too, and says so for the Workspace", async () => {
		// A monorepo, its Workspace a subfolder; a folder in no repository.
		const base = makeTempDir("devhub-wsp-");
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
			ask: trustsAll,
			identify: (_runtime, root) => readFolderIdentity(GIT, root),
			workTree: (_runtime, directory) => readWorkTree(GIT, directory),
			probe: () => ({}) as McpProbe,
		}).trust;
		const machine = new LocalRuntime();
		let user = "";
		const said: Said[] = [];
		const log: string[] = [];
		const store = settingsStore({
			programsCovered: (place, targets) =>
				folderTrust.programsCovered(machine, place?.folder, targets),
			trust: (place) => folderTrust.trustOf(place.machine, place.folder),
			place: () => Promise.resolve({ folder, machine }),
			user: () => Promise.resolve(user),
			log: (line) => log.push(line),
			said: into(said),
		});
		const taken = async (line: string) => {
			user = line;
			return store.state(W1);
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
			// Beside the Workspace, in its repository.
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
		// In no repository, outside the folder.
		expect(
			(await taken('ruff.path = ["../../outside/ruff"]')).settings,
		).toEqual({
			ruff: { path: ["../../outside/ruff"] },
		});
		await folderTrust.check(machine, folder, ASKER, aTrustStart());
		expect((await taken('ruff.path = ["../tools/ruff"]')).settings).toEqual({
			ruff: { path: ["../tools/ruff"] },
		});
		// A program of another repository.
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
		// What has no Workspace.
		said.length = 0;
		user = 'ruff.path = ["bin/ruff"]';
		expect((await store.personState()).settings).toEqual({});
		expect(said.filter(([scope]) => scope === null)).toEqual([]);
		expect(log).toContainEqual(
			expect.stringMatching(
				/^the settings: editor-settings\.toml: "ruff\.path" は "bin\/ruff" を指していますが、すべてのワークスペースに共通のサーバーには、そのプログラムを置くフォルダがありません/u,
			),
		);
		await rm(base, { recursive: true, force: true });
	});

	it("tells its listeners to start again what was started on the folder's files, or without them, as trust goes and comes", async () => {
		const folder = join(scratch, "revoked");
		await put(
			folder,
			VSCODE_FILE,
			'{ "ruff.path": ["/opt/ruff"], "gopls.staticcheck": true }',
		);
		let trusted = true;
		const told: [unknown, boolean][] = [];
		const store = settingsStore({
			trust: () => standing(trusted),
			place: at(folder),
		});
		store.onDidChange((_workspace, settings, restart) =>
			told.push([settings, restart]),
		);
		expect(await store.read(W1)).toEqual({
			ruff: { path: ["/opt/ruff"] },
			gopls: { staticcheck: true },
		});
		trusted = false;
		await store.trustChanged();
		expect(told).toEqual([[{}, true]]);
		trusted = true;
		await store.trustChanged();
		expect(told.at(-1)).toEqual([
			{ ruff: { path: ["/opt/ruff"] }, gopls: { staticcheck: true } },
			true,
		]);
		// A change of a file read all along.
		await put(folder, VSCODE_FILE, '{ "ruff.path": ["/opt/ruff"] }');
		await store.fileChanged(W1, join(folder, VSCODE_FILE));
		expect(told.at(-1)).toEqual([{ ruff: { path: ["/opt/ruff"] } }, false]);
	});

	it("asks trust at each read, never keeping it, and restarts the servers when a program the person's file names goes with it", async () => {
		const folder = join(scratch, "asked-each-read");
		await mkdir(folder, { recursive: true });
		let trusted = true;
		let asked = 0;
		const told: [unknown, boolean][] = [];
		const store = settingsStore({
			// Its own folder's programs only while it is trusted.
			programsCovered: (_place, targets) =>
				Promise.resolve(
					targets.map((target) =>
						!trusted && target.startsWith(`${folder}/`)
							? `ワークスペースのフォルダ ${folder} の中にあり、そのフォルダは信頼されていません`
							: undefined,
					),
				),
			trust: () => {
				asked += 1;
				return standing(trusted);
			},
			place: at(folder),
			user: () =>
				Promise.resolve('python.defaultInterpreterPath = ".venv/bin/python"'),
		});
		store.onDidChange((_workspace, settings, restart) =>
			told.push([settings, restart]),
		);
		const taken = { python: { defaultInterpreterPath: ".venv/bin/python" } };
		expect(await store.read(W1)).toEqual(taken);
		expect(await store.read(W1)).toEqual(taken);
		expect(asked).toBe(2);
		// Trust gone with nothing told of it (its repository changed under it,
		// say).
		trusted = false;
		expect(await store.read(W1)).toEqual({});
		expect(told).toEqual([[{}, true]]);
		// Back, by Settings ▸ Trust.
		trusted = true;
		await store.trustChanged();
		expect(told.at(-1)).toEqual([taken, false]);
	});

	it("reads again a Workspace whose trust changed while it was read, the first read too", async () => {
		const folder = join(scratch, "trust-mid-read");
		await put(folder, VSCODE_FILE, '{ "ruff.path": ["/opt/ruff"] }');
		let trusted = true;
		let first: (() => void) | undefined;
		let asked = 0;
		const store = settingsStore({
			trust: async () => {
				asked += 1;
				const now = await standing(trusted);
				if (asked > 1) return now;
				// The first answer comes after trust has changed.
				return new Promise((resolve) => {
					first = () => resolve(now);
				});
			},
			place: at(folder),
		});
		const reading = store.read(W1);
		await expect.poll(() => first).toBeDefined();
		trusted = false;
		const changed = store.trustChanged();
		first!();
		expect(await reading).toEqual({});
		await changed;
		expect(await store.read(W1)).toEqual({});
		expect(asked).toBeGreaterThanOrEqual(3);
	});

	it("reads as untrusted, with no program named, a Workspace whose trust changed each of 3 times it was read, and says so", async () => {
		const folder = join(scratch, "trust-unsettled");
		await put(
			folder,
			VSCODE_FILE,
			'{ "ruff.path": ["/opt/ruff"], "ruff.lint.select": ["E"] }',
		);
		let asked = 0;
		const said: Said[] = [];
		const store = settingsStore({
			trust: () => {
				asked += 1;
				// Each of the first 3 answers comes with trust changed again.
				if (asked <= 3) void store.trustChanged();
				return standing(true);
			},
			place: at(folder),
			user: () =>
				Promise.resolve('[ruff]\ninterpreter = ["/usr/bin/python3"]\n'),
			said: into(said),
		});
		expect(await store.read(W1)).toEqual({});
		expect(asked).toBe(3);
		expect(said[0]?.[1]).toContain(
			"信頼: 確かめるたびに、信頼するフォルダが変わりました（3 回）。そのため設定は信頼されていないものとして読み、プログラムは指定しません",
		);
		// The reads that follow the last change tell what it is.
		await expect
			.poll(() => store.read(W1))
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
		await put(folder, VSCODE_FILE, '{ "gopls.staticcheck": true }');
		const said: Said[] = [];
		const store = settingsStore({
			extensionRules: () => {
				throw new Refusal("lock.json is not JSON");
			},
			place: at(folder),
			said: into(said),
		});
		const { settings, problems } = await store.state(W1);
		expect(settings).toEqual({ gopls: { staticcheck: true } });
		expect(problems.map(settingsProblemText)).toEqual([
			"インストールされた拡張機能: 宣言する設定を読めませんでした。前回読んだ内容を使います: lock.json is not JSON",
		]);
		await store.state(W1);
		expect(said.filter(([scope]) => scope === null)).toEqual([
			[
				null,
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
		const store = settingsStore({
			place: async () => {
				inFlight += 1;
				most = Math.max(most, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight -= 1;
				return { folder, machine: new LocalRuntime() };
			},
		});
		await Promise.all([store.state(W1), store.state(W1), store.state(W1)]);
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
		await put(folder, VSCODE_FILE, VSCODE);
		const log: string[] = [];
		const told: unknown[] = [];
		const store = settingsStore({
			place: at(folder),
			log: (line) => log.push(line),
		});
		store.onDidChange((workspaceId, settings) =>
			told.push([workspaceId, settings]),
		);
		expect(await store.get(W1, "python.analysis.typeCheckingMode")).toBe(
			"basic",
		);
		expect(log).toEqual([
			`the settings of w1 (${folder}): .vscode/settings.json: [python] は言語ごとの上書きです。DevHub は読み込みません`,
		]);
		const after = await store.set(
			W1,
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
		const path = join(folder, DEVHUB_FILE);
		await writeFile(
			path,
			`# mine\n"x.y" = 1 # ?\nwhen = 2020-01-01\nruff.path = ["/x/ruff"]\n\n${await readFile(path, "utf8")}`,
		);
		await store.set(W1, "ruff.path", ["/y/ruff"]);
		await store.set(W1, "ruff.lint.select", ["E", "F"]);
		const text = await readFile(path, "utf8");
		expect(text).toMatch(
			/^# mine\n"x\.y" = 1 # \?\nwhen = 2020-01-01\nruff\.path = \["\/y\/ruff"\]\nruff\.lint\.select = \[ "E", "F" \]\n\n/u,
		);
		expect(await store.get(W1, "ruff")).toEqual({
			path: ["/y/ruff"],
			lint: { select: ["E", "F"] },
		});
		await store.set(W1, "ruff.lint.select", undefined);
		expect(await store.get(W1, "ruff.lint")).toBeNull();
		await expect(store.set(W1, "x", null)).rejects.toThrow(
			/TOML には null がありません/u,
		);
		expect(await readFile(join(folder, VSCODE_FILE), "utf8")).toBe(VSCODE);
		// An edit by hand.
		const count = told.length;
		await writeFile(path, 'python.analysis.typeCheckingMode = "off"\n');
		expect(await store.get(W1, "python.analysis.typeCheckingMode")).toBe("off");
		expect(told).toHaveLength(count + 1);
	});

	it("puts editor-settings.toml under the Workspace's files, and tells its edit", async () => {
		const folder = join(scratch, "user");
		await put(folder, DEVHUB_FILE, "gopls.usePlaceholders = false\n");
		let user: string | undefined =
			"[gopls]\nusePlaceholders = true\nstaticcheck = true\n";
		const told: unknown[] = [];
		const log: string[] = [];
		const said: Said[] = [];
		const store = settingsStore({
			place: at(folder),
			user: () => Promise.resolve(user),
			log: (line) => log.push(line),
			said: into(said),
		});
		store.onDidChange((workspaceId, settings) =>
			told.push([workspaceId, settings]),
		);
		expect(await store.get(W1, "gopls")).toEqual({
			usePlaceholders: false,
			staticcheck: true,
		});
		// Unchanged.
		await store.checkUser();
		expect(told).toEqual([]);
		user = "[gopls]\nstaticcheck = false\n";
		await store.checkUser();
		expect(told).toEqual([
			["w1", { gopls: { usePlaceholders: false, staticcheck: false } }],
		]);
		expect(said).toEqual([]);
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
		const state = await store.state(W1);
		expect(state.settings).toEqual({
			gopls: { usePlaceholders: false, staticcheck: false },
		});
		expect(settingsProblemText(state.problems[0]!)).toMatch(
			/^editor-settings\.toml: 読み込みません: /u,
		);
		expect(said).toHaveLength(1);
		user = undefined;
		await store.checkUser();
		expect(told).toHaveLength(2);
		expect(told[1]).toEqual(["w1", { gopls: { usePlaceholders: false } }]);
	});

	it("keeps what a Workspace's file last gave while it does not read, and says it once", async () => {
		const folder = join(scratch, "broken");
		await put(folder, DEVHUB_FILE, "a = 1\n");
		await put(folder, VSCODE_FILE, '{ "[python]": {}, "b": 2 }');
		const said: Said[] = [];
		const store = settingsStore({
			place: at(folder),
			said: into(said),
		});
		expect(await store.read(W1)).toEqual({ a: 1, b: 2 });
		expect(said).toEqual([]);
		await put(folder, DEVHUB_FILE, "a = \n");
		expect(await store.read(W1)).toEqual({ a: 1, b: 2 });
		expect(await store.read(W1)).toEqual({ a: 1, b: 2 });
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBe("w1");
		expect(said[0]?.[1]).toHaveLength(1);
		expect(said[0]?.[1][0]).toMatch(
			/^\.devhub\/editor-settings\.toml: 読み込みません: .*。読めるまでは、前回読んだ内容を使います$/u,
		);
		// Mended, then broken again.
		await put(folder, DEVHUB_FILE, "a = 3\n");
		expect(await store.read(W1)).toEqual({ a: 3, b: 2 });
		expect(said[1]).toEqual(["w1", []]);
		await put(folder, DEVHUB_FILE, "a = \n");
		expect(await store.read(W1)).toEqual({ a: 3, b: 2 });
		expect(said).toHaveLength(3);
		// VS Code's file not JSON, then not an object.
		await put(folder, VSCODE_FILE, "{ nope");
		expect(await store.read(W1)).toEqual({ a: 3, b: 2 });
		expect(said.at(-1)?.[1]).toContainEqual(
			expect.stringMatching(
				/^\.vscode\/settings\.json: 読み込みません: コメント付きの JSON として読めません.*。読めるまでは、前回読んだ内容を使います$/u,
			),
		);
		await put(folder, VSCODE_FILE, "[1]");
		expect(await store.read(W1)).toEqual({ a: 3, b: 2 });
		expect(said.at(-1)?.[1]).toContainEqual(
			".vscode/settings.json: 読み込みません: 中身がテーブルではありません。読めるまでは、前回読んだ内容を使います",
		);
		await rm(join(folder, VSCODE_FILE));
		await put(folder, DEVHUB_FILE, "a = 4\n");
		expect(await store.read(W1)).toEqual({ a: 4 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	describe("writes a key only over the whole of what it read", () => {
		async function written(
			name: string,
			text: string | Buffer,
			machine: LocalRuntime = new LocalRuntime(),
		) {
			const folder = join(scratch, name);
			const path = join(folder, DEVHUB_FILE);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, text);
			const said: string[][] = [];
			const store = settingsStore({
				place: () => Promise.resolve({ folder, machine }),
				said: (_scope, problems) =>
					said.push(problems.map(settingsProblemText)),
			});
			return { path, store, said };
		}

		it("not over one longer than it reads, which loses nothing of its end", async () => {
			const long = `a = 1\n${"# a line of the person's\n".repeat(50_000)}b = 2\n`;
			const { path, store, said } = await written("too-long", long);
			await expect(store.set(W1, "a", 3)).rejects.toThrow(/大きすぎる/u);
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
			await store.read(W1);
			after = async () => {
				after = undefined;
				await writeFile(path, "a = 1\nmine = true\n");
			};
			await expect(store.set(W1, "a", 3)).rejects.toThrow(
				/読んだあとに変更された/u,
			);
			expect(await readFile(path, "utf8")).toBe("a = 1\nmine = true\n");
			await store.set(W1, "a", 3);
			expect(await readFile(path, "utf8")).toBe("a = 3\nmine = true\n");
		});

		it("not over bytes that are no text", async () => {
			const bytes = Buffer.concat([
				Buffer.from("a = 1 # "),
				Buffer.from([0x93, 0xfa]),
				Buffer.from("\n"),
			]);
			const { path, store } = await written("no-text", bytes);
			await expect(store.set(W1, "a", 3)).rejects.toThrow(/UTF-8/u);
			expect(await readFile(path)).toEqual(bytes);
		});
	});

	it("keeps what its files last gave when its machine does not answer, or its folder is not found", async () => {
		const folder = join(scratch, "unanswered");
		await put(folder, DEVHUB_FILE, "a = 1\n");
		const local = new LocalRuntime();
		let failing: "read" | "place" | undefined;
		const said: Said[] = [];
		const store = settingsStore({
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
			said: into(said),
		});
		expect(await store.read(W1)).toEqual({ a: 1 });
		failing = "read";
		expect(await store.read(W1)).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual([
			"w1",
			[
				".vscode/settings.json: 読めませんでした（m1）: connection reset。読めるまでは空として扱います",
				".devhub/editor-settings.toml: 読めませんでした（m1）: connection reset。読めるまでは、前回読んだ内容を使います",
			],
		]);
		failing = "place";
		expect(await store.read(W1)).toEqual({ a: 1 });
		expect(said.at(-1)?.[1]).toContain(
			".devhub/editor-settings.toml: 読めませんでした: フォルダが見つかりませんでした: the machine is not answering。読めるまでは、前回読んだ内容を使います",
		);
		failing = undefined;
		expect(await store.read(W1)).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	it("tells every reader an edit of editor-settings.toml that a Workspace read before its watch fired", async () => {
		let user = "[gopls]\nstaticcheck = true\n";
		const person: unknown[] = [];
		const told: unknown[] = [];
		const store = settingsStore({
			place: () =>
				Promise.resolve({
					folder: join(scratch, "none"),
					machine: new LocalRuntime(),
				}),
			user: () => Promise.resolve(user),
		});
		store.onDidChangePerson((settings) => person.push(settings));
		store.onDidChange((workspaceId) => told.push(workspaceId));
		await store.personState();
		await store.state(W1);
		await store.state(W2);
		user = "[gopls]\nstaticcheck = false\n";
		await store.state(W2);
		await store.checkUser();
		expect(person).toEqual([{ gopls: { staticcheck: false } }]);
		expect(told.sort()).toEqual(["w1", "w2"]);
	});

	it("inspects with nothing done, and forgets a closed Workspace, taking down what it said", async () => {
		const folder = join(scratch, "inspected");
		await put(folder, DEVHUB_FILE, "a = 1\n");
		const said: Said[] = [];
		const told: unknown[] = [];
		const logged: string[] = [];
		let open = true;
		const store = settingsStore({
			place: () =>
				Promise.resolve(
					open ? { folder, machine: new LocalRuntime() } : undefined,
				),
			log: (line) => logged.push(line),
			said: into(said),
		});
		store.onDidChange((workspaceId) => told.push(workspaceId));
		await store.read(W1);
		await put(folder, DEVHUB_FILE, "a = \n");
		const inspected = await store.inspect(W1);
		expect(inspected.settings).toEqual({ a: 1 });
		expect(inspected.problems).toHaveLength(1);
		expect([said, told, logged]).toEqual([[], [], []]);
		await store.read(W1);
		expect(said).toHaveLength(1);
		store.keepOnly([]);
		expect(said.at(-1)).toEqual(["w1", []]);
		open = false;
		await expect(store.read(W1)).rejects.toThrow(/もう開いてい/u);
		await expect(store.set(W1, "a", 2)).rejects.toThrow(/もう開いてい/u);
	});

	it("says nothing of a Workspace closed while its settings were read, nor of its servers after", async () => {
		const folder = join(scratch, "closed-meanwhile");
		await put(folder, VSCODE_FILE, "{ not json");
		const said: unknown[] = [];
		const store = settingsStore({
			place: () => {
				store.keepOnly([]);
				return Promise.resolve({ folder, machine: new LocalRuntime() });
			},
			said: (scope, problems) => said.push([scope, problems]),
		});
		await expect(store.read(W1)).rejects.toThrow(/もう開いてい/u);
		store.serverProblems(W1, "host", [
			{ file: "a", kind: "program", message: "b" },
		]);
		store.waitsForTrust(W1, { servers: ["one"] });
		expect(said).toEqual([]);
		expect(store.untrusted()).toEqual([]);
	});

	it("says a file left at a layer's old name, and does not read it", async () => {
		const folder = join(scratch, "old-name");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(join(folder, ".devhub", "settings.toml"), "a = 1\n");
		const said: Said[] = [];
		const store = settingsStore({
			place: at(folder),
			said: into(said),
		});
		expect(await store.read(W1)).toEqual({});
		expect(said).toEqual([
			[
				"w1",
				[
					".devhub/settings.toml: 読み込みません。.devhub/editor-settings.toml の古い名前です。その名前に変えてください",
				],
			],
		]);
		await rm(join(folder, ".devhub", "settings.toml"));
		await put(folder, DEVHUB_FILE, "a = 1\n");
		expect(await store.read(W1)).toEqual({ a: 1 });
		expect(said.at(-1)).toEqual(["w1", []]);
	});

	it("cannot tell where a container's program is when no container is known for the Workspace", async () => {
		const asked: unknown[] = [];
		const store = settingsStore({
			programsCovered: (_place, targets) => {
				asked.push(targets);
				return Promise.resolve(targets.map(() => undefined));
			},
			place: () =>
				Promise.resolve({ folder: scratch, machine: new LocalRuntime() }),
		});
		expect(
			await store.programsCovered(W1, ["/workspaces/w/ruff"], "toolchain"),
		).toEqual([
			"場所を判断できません（w1 のサーバーはコンテナで動きますが、そのコンテナがわかりません）",
		]);
		expect(asked).toEqual([]);
	});

	it("says what waits for the folder's trust with its files, once a document wants it, until the folder is trusted", async () => {
		const folder = join(scratch, "waits");
		await mkdir(folder, { recursive: true });
		let trusted = false;
		const store = settingsStore({
			programsCovered: (_place, targets) =>
				Promise.resolve(targets.map(() => "it is in the folder")),
			trust: () => standing(trusted),
			place: at(folder),
			user: () => Promise.resolve('[ruff]\npath = [".venv/bin/ruff"]\n'),
			said: (scope, problems) =>
				said.push([scope?.workspaceId, problems.length]),
		});
		const said: unknown[] = [];
		const told: unknown[] = [];
		store.onDidChangeUntrusted((workspaceId, one) =>
			told.push([workspaceId, one]),
		);
		await store.state(W1);
		// Nothing there wanted to run, and it has no files.
		expect(store.untrusted()).toEqual([]);
		const reason = (await store.whyUntrusted(W1))?.reason;
		for (const said of [reason?.message, reason?.shown])
			expect(said).toMatch(
				/\/home\/user\/w を信頼していないため、起動していません。.*「未信頼」.*信頼/u,
			);
		expect(reason?.message).toContain("マスターが");
		expect(reason?.shown).toContain("「未信頼」を押すか");
		expect(reason?.shown).not.toContain("マスター");
		store.waitsForTrust(W1, { servers: ["taplo"] });
		store.waitsForTrust(W1, {
			servers: ["gopls"],
			extensions: ["Tasks"],
		});
		store.waitsForTrust(W1, { servers: ["gopls"] });
		expect(told).toHaveLength(2);
		expect(store.untrusted()).toMatchObject([
			{
				workspace: "w1",
				folder,
				files: [],
				servers: ["gopls", "taplo"],
				extensions: ["Tasks"],
				trust: { kind: "ok", value: { unit: { path: "/home/user/w" } } },
			},
		]);
		expect(said).toEqual([]);
		trusted = true;
		await store.trustChanged();
		expect(await store.whyUntrusted(W1)).toBeUndefined();
		expect(told.at(-1)).toEqual(["w1", undefined]);
		expect(said).toEqual([["w1", 1]]);
	});

	it("lets nothing start where the folder, or its trust, cannot be told", async () => {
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
				(await settingsStore({ place: at("/w"), ...ports }).whyUntrusted(W1))
					?.reason.shown,
			).toMatch(why);
	});

	it("says each other folder a server waits for by itself, beside the Workspace's own, until it is trusted", async () => {
		const machine = new LocalRuntime();
		const container = {
			kind: "open" as const,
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
		const store = settingsStore({
			trust: async (place, root) => {
				if (root !== undefined)
					asked.push([root, place.container === undefined]);
				return standing(trusted.has(root ?? "w"));
			},
			place: () =>
				Promise.resolve({ folder: "/home/user/w", machine, container }),
		});
		const told: unknown[] = [];
		store.onDidChangeUntrusted((workspaceId, one) =>
			told.push([workspaceId, one]),
		);
		await store.state(W1);
		const wait = async (root: string, where: "machine" | "toolchain") => {
			const waits = await store.whyUntrusted(W1, {
				root,
				where,
			});
			expect(waits?.reason.shown).toMatch(
				/信頼していないため、起動していません/u,
			);
			if (waits?.other === undefined) throw new Error("no other folder");
			store.waitsForTrust(W1, {
				servers: ["gopls"],
				other: waits.other,
			});
			return waits.other.folder;
		};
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
		expect(told).toEqual([
			["w1", undefined],
			["w1", undefined],
		]);
		trusted.add("/work/lib");
		await store.trustChanged();
		expect(store.untrusted()).toMatchObject([{ folder: "/home/user/dep" }]);
		trusted.delete("w");
		expect(
			await store.whyUntrusted(W1, {
				root: "/home/user/dep",
				where: "machine",
			}),
		).not.toHaveProperty("other");
		store.keepOnly([]);
		expect(store.untrusted()).toEqual([]);
	});

	it("counts a trust that could not be told as none, but for what was read under one that could", async () => {
		const folder = join(scratch, "trust-unknown");
		await put(folder, VSCODE_FILE, '{ "ruff.path": ["./x"] }');
		let told = false;
		const store = settingsStore({
			trust: () =>
				told
					? standing(true)
					: Promise.reject(new Refusal("git did not answer")),
			place: at(folder),
		});
		const { settings, problems } = await store.state(W1);
		expect(settings).toEqual({});
		expect(store.untrusted()).toMatchObject([
			{ trust: { kind: "refused", refusal: "git did not answer" } },
		]);
		expect(problems.map(settingsProblemText)).toEqual([
			expect.stringMatching(
				/^\.vscode\/settings\.json: 読んでいません。フォルダを信頼しているか判断できなかったため（git did not answer）です/u,
			),
		]);
		await expect(store.set(W1, "ruff.path", ["./x"])).rejects.toThrow(
			/git did not answer/u,
		);
		// Told once, then not, as of a git that fails for a moment.
		told = true;
		const taken = await store.read(W1);
		expect(taken).toEqual({ ruff: { path: ["./x"] } });
		told = false;
		expect(await store.read(W1)).toEqual(taken);
		expect(store.untrusted()).toEqual([]);
		await store.trustChanged();
		expect(await store.read(W1)).toEqual({});
	});

	it("says a broken editor-settings.toml when its watch fires, with no Workspace reading it", async () => {
		const said: Said[] = [];
		const store = settingsStore({
			place: () => Promise.reject(new Error("no Workspace")),
			user: () => Promise.resolve("[gopls\n"),
			said: into(said),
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
		const store = settingsStore({
			place: () => Promise.reject(new Error("no Workspace")),
			user: () => Promise.resolve(user),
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
		await put(folder, "x", "#!/bin/sh\nexit 0\n");
		await chmod(join(folder, "x"), 0o755);
		await put(
			folder,
			VSCODE_FILE,
			'{ "ruff.path": ["./x"], "ruff.lint.select": ["E"] }',
		);
		await put(
			folder,
			DEVHUB_FILE,
			'[python]\ndefaultInterpreterPath = "./x"\n',
		);
		let trusted = false;
		const said: Said[] = [];
		const told: unknown[] = [];
		const unread: unknown[] = [];
		const store = settingsStore({
			trust: () => standing(trusted),
			place: at(folder),
			user: () =>
				Promise.resolve('[ruff]\ninterpreter = ["/usr/bin/python3"]\n'),
			said: into(said),
		});
		store.onDidChange((workspaceId, settings) =>
			told.push([workspaceId, settings]),
		);
		store.onDidChangeUntrusted((workspaceId, one) =>
			unread.push([workspaceId, one?.files]),
		);
		const { settings: tree, problems } = await store.state(W1);
		expect(tree).toEqual({ ruff: { interpreter: ["/usr/bin/python3"] } });
		expect(settingsProgram(["ruff", "server"], tree, folder)).toEqual({
			kind: "same",
		});
		expect(problems.map(settingsProblemText)).toEqual([
			expect.stringMatching(UNREAD),
			expect.stringMatching(UNREAD),
		]);
		expect(said).toEqual([]);
		expect(unread).toEqual([
			["w1", [".vscode/settings.json", ".devhub/editor-settings.toml"]],
		]);
		expect(store.untrusted()).toMatchObject([
			{
				workspace: "w1",
				folder,
				trust: { kind: "ok", value: { unit: { path: "/home/user/w" } } },
			},
		]);
		for (const value of [["E"], undefined])
			await expect(store.set(W1, "ruff.lint.select", value)).rejects.toThrow(
				/^ruff\.lint\.select を \.devhub\/editor-settings\.toml に書き込みませんでした: .*\/home\/user\/w を信頼していないためです.*信頼/u,
			);
		trusted = true;
		await store.trustChanged();
		expect(unread.at(-1)).toEqual(["w1", undefined]);
		expect(store.untrusted()).toEqual([]);
		await store.set(W1, "python.defaultInterpreterPath", undefined);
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
			settingsProgram(["ruff", "server"], await store.read(W1), folder),
		).toEqual({ kind: "program", path: join(folder, "x"), why: "ruff.path" });
	});

	it("keeps what the extensions declare, each setting of its type, read again when they change", async () => {
		const folder = join(scratch, "declared");
		await put(
			folder,
			DEVHUB_FILE,
			"[copilot]\nproxy = 1\n[docker]\ninterval = 1.5\nlog_tail = 50\n",
		);
		let rules: { declared: DeclaredSetting[] } = { declared: [] };
		let unreadable = false;
		const said: string[][] = [];
		const told: unknown[] = [];
		const logged: string[] = [];
		const store = settingsStore({
			extensionRules: () => {
				if (unreadable) throw new Refusal("the lock is not JSON");
				return rules;
			},
			place: at(folder),
			user: () => Promise.resolve('[copilot]\nproxy = "http://mine:3128"\n'),
			log: (line) => logged.push(line),
			said: (_scope, problems) => said.push(problems.map(settingsProblemText)),
		});
		store.onDidChange((_workspace, settings) => told.push(settings));
		// Nothing declared yet (no extension loaded).
		expect(await store.read(W1)).toEqual({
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
		unreadable = true;
		await store.rulesChanged();
		expect(await store.read(W1)).toEqual({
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
