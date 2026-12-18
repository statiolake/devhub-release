import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	API_MEMBERS,
	BROKER_MESSAGES,
	CAPABILITIES,
	checkHostGrants,
	describeProblems,
	effectiveCapabilities,
	type ExtensionManifest,
	grantedAt,
	HOST_SENSITIVE,
	manifestRefusal,
	parseHostGrants,
	parseManifest,
	partPlace,
	partsForEvent,
	extensionPartSettings,
	extensionSettingDeclarations,
	extensionTreeRules,
	validateManifest,
} from "./extensionManifest.js";

const SAMPLE = new URL(
	"../../../../packages/extension-api/test/sample/manifest.json",
	import.meta.url,
);

/** The design's own example (`docs/editor-extensions.md`, "What an extension is"), in the chord grammar. */
function docker(): Record<string, unknown> {
	return {
		name: "docker",
		title: "Docker",
		version: "1.2.0",
		apiVersion: 4,
		activation: ["startup", "language:rust"],
		command: {
			palette: [{ id: "open", title: "Docker: Show Containers" }],
		},
		page: { title: "Docker", icon: "container" },
		parts: {
			ui: {
				main: "dist/ui.js",
				capabilities: [
					"page",
					"ui.ask",
					"clipboard.write",
					"workspaces.attach",
					"secrets",
				],
			},
			machine: {
				main: "dist/machine.js",
				node: { exec: ["docker"], fs: { read: ["${root}"] } },
				capabilities: ["ui.read", "ui.notify", "terminal", "editor.write"],
			},
		},
		secrets: [{ slot: "token", description: "…", part: "ui" }],
		settings: {
			interval: {
				type: "integer",
				scope: "workspace",
				default: 5000,
				description: "Poll while shown, ms",
			},
		},
	};
}

function valid(value: unknown): ExtensionManifest {
	const result = validateManifest(value);
	if (!result.ok) throw new Error(describeProblems(result.problems));
	return result.manifest;
}

/**
 * A manifest being broken on purpose: any key, any shape, which is what
 * the validator is for.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Draft = Record<string, any>;

/** The problems of a manifest changed by `change`, as `path: message` lines. */
function refusals(change: (m: Draft) => void): string[] {
	const manifest = structuredClone(docker()) as Draft;
	change(manifest);
	const result = validateManifest(manifest);
	if (result.ok) throw new Error("accepted");
	return result.problems.map((p) => `${p.path}: ${p.message}`);
}

describe("validateManifest", () => {
	it("takes the design's example, with the defaults filled in", () => {
		const manifest = valid(docker());
		expect(manifest.page).toEqual({
			title: "Docker",
			icon: "container",
		});
		expect(manifest.command).toEqual({
			part: "ui",
			palette: [{ id: "open", title: "Docker: Show Containers" }],
			task: [],
			fileTree: [],
		});
		expect(manifest.parts.machine?.node).toEqual({
			fs: { read: ["${root}"], write: [] },
			exec: ["docker"],
			worker: false,
			net: false,
		});
		expect(manifest.parts.ui?.servers).toEqual([]);
		expect(manifest.settings.interval).toEqual({
			scope: "workspace",
			scopes: ["global"],
			schema: {
				type: "number",
				integer: true,
				description: "Poll while shown, ms",
			},
			default: 5000,
			description: "Poll while shown, ms",
		});
	});

	it("takes an ex command from an Editor extension", () => {
		const input = docker();
		input.editor = true;
		(input.command as Record<string, unknown>).ex = "Docker";
		const manifest = valid(input);
		expect(manifest.command?.ex).toBe("Docker");
	});

	it("takes the sample extension's manifest, all three roles", () => {
		const result = parseManifest(readFileSync(SAMPLE, "utf8"));
		if (!result.ok) throw new Error(describeProblems(result.problems));
		const { manifest } = result;
		expect(Object.keys(manifest.parts)).toEqual(["ui", "machine", "toolchain"]);
		expect(manifest.page).toEqual({
			title: "Sample",
			icon: "beaker",
		});
		expect(manifest.parts.toolchain?.servers).toEqual([
			{
				id: "rust-analyzer",
				command: ["rust-analyzer"],
				languages: ["rust"],
				initializationOptions: {},
				settings: {},
				personOnly: [],
			},
		]);
		expect(manifest.parts.toolchain?.node?.worker).toBe(true);
	});

	it("takes a ui part's host declarations", () => {
		const manifest = valid({
			...docker(),
			parts: {
				ui: {
					main: "dist/ui.js",
					capabilities: ["page", "host.fs", "host.exec", "host.net", "secrets"],
					host: {
						fs: { read: ["~/.config/github-copilot"] },
						exec: ["gh"],
						net: ["https://api.github.com"],
					},
				},
			},
		});
		expect(manifest.parts.ui?.host).toEqual({
			fs: { read: ["~/.config/github-copilot"], write: [] },
			exec: ["gh"],
			net: ["https://api.github.com"],
		});
	});

	it("refuses another API version with the design's sentence", () => {
		expect(refusals((m) => (m.apiVersion = 2))).toEqual([
			`apiVersion: "docker" は DevHub の拡張 API 2 向けです。この DevHub は API 4 のため、API 4 向けの版が必要です`,
		]);
	});

	it("says another API version to the person in one Japanese sentence, which way it is", () => {
		const problems = (api: number) => {
			const result = validateManifest({ ...docker(), apiVersion: api });
			if (result.ok) throw new Error("accepted");
			return result.problems;
		};
		expect(manifestRefusal(problems(3), "me/copilot.devhub v0.10.0")).toBe(
			"me/copilot.devhub v0.10.0 は拡張 API 3 向けです。この DevHub は API 4 です。API 4 向けの版に上げてください。",
		);
		expect(manifestRefusal(problems(5), "me/copilot.devhub v2.0.0")).toBe(
			"me/copilot.devhub v2.0.0 は拡張 API 5 向けです。この DevHub は API 4 です。DevHub を更新してください。",
		);
	});

	it("refuses text that is not JSON", () => {
		const result = parseManifest("{");
		expect(result.ok).toBe(false);
		expect(!result.ok && describeProblems(result.problems)).toMatch(
			/^マニフェスト: JSON として読めません: /u,
		);
	});

	it.each<[string, (m: Draft) => void, string]>([
		[
			"an unknown top-level key",
			(m) => (m.contributes = {}),
			"contributes: ここに置けるキーではありません",
		],
		[
			"a bad name",
			(m) => (m.name = "Docker"),
			"name: 英小文字・数字・`-`（先頭は英字）にしてください",
		],
		[
			"a bad version",
			(m) => (m.version = "v1"),
			"version: 1.2.0 のようなバージョンにしてください",
		],
		[
			"no parts",
			(m) => (m.parts = {}),
			"parts: パートを 1 つ以上書いてください",
		],
		[
			"an unknown role",
			(m) => (m.parts.wasm = { main: "a.wasm" }),
			"parts.wasm: ここに置けるキーではありません",
		],
		[
			"an unknown part key",
			(m) => (m.parts.machine.kind = "wasm"),
			"parts.machine.kind: ここに置けるキーではありません",
		],
		[
			"node on a ui part",
			(m) => (m.parts.ui.node = { worker: true }),
			"parts.ui.node: ui パートは Node を持たない Worker のため、node は書けません",
		],
		[
			"an unknown node key",
			(m) => (m.parts.machine.node.network = true),
			"parts.machine.node.network: ここに置けるキーではありません",
		],
		[
			"a node flag that is not a boolean",
			(m) => (m.parts.machine.node.worker = "yes"),
			"parts.machine.node.worker: true か false にしてください",
		],
		[
			"an unknown capability",
			(m) => m.parts.machine.capabilities.push("fs"),
			`parts.machine.capabilities[4]: "fs" という capability はありません`,
		],
		[
			"page on a machine part",
			(m) => m.parts.machine.capabilities.push("page"),
			`parts.machine.capabilities[4]: "page" は ui パートだけが宣言できます`,
		],
		[
			"a repeated capability",
			(m) => m.parts.machine.capabilities.push("terminal"),
			`parts.machine.capabilities[4]: "terminal" が重複しています`,
		],
		[
			"an absolute main",
			(m) => (m.parts.ui.main = "/etc/x.js"),
			"parts.ui.main: 拡張機能の中のパスにしてください",
		],
		[
			"a main with ..",
			(m) => (m.parts.ui.main = "dist/../../x.js"),
			"parts.ui.main: 拡張機能の中のパスにしてください",
		],
		[
			"an unknown variable",
			(m) => (m.parts.machine.node.fs.read = ["${home}/x"]),
			"parts.machine.node.fs.read[0]: ${home} は使えません",
		],
		[
			"${git} inside a path",
			(m) => (m.parts.machine.node.fs.read = ["${git}/refs"]),
			"parts.machine.node.fs.read[0]: ${git} は node.fs.read の 1 項目全体としてだけ使えます",
		],
		[
			"${git} to write",
			(m) => (m.parts.machine.node.fs.write = ["${git}"]),
			"parts.machine.node.fs.write[0]: ${git} は node.fs.read の 1 項目全体としてだけ使えます",
		],
		[
			"a relative place path",
			(m) => (m.parts.machine.node.fs.write = ["target"]),
			"parts.machine.node.fs.write[0]: 絶対パスにするか",
		],
		[
			"a program by a relative path",
			(m) => (m.parts.machine.node.exec = ["bin/core"]),
			"parts.machine.node.exec[0]: 絶対パスにするか",
		],
		[
			"a page's placement (one placement: a pane of its own)",
			(m) => (m.page.placement = "editor"),
			"page.placement: マニフェストにはもう書けません。ページの置き場所は専用のペーン 1 つだけで、show_page:<owner/repo>（または拡張機能の ex コマンド）でフォーカス中のペーンの右に開きます。削除してください",
		],
		[
			"a chord in the manifest (keys are the person's, decision 13)",
			(m) => (m.page.chord = "Cmd+r"),
			"page.chord: ここに置けるキーではありません",
		],
		[
			"an editor marker that is not a boolean",
			(m) => (m.editor = "yes"),
			"editor: true か false にしてください",
		],
		[
			"a page with no ui part",
			(m) => delete m.parts.ui,
			"page: ページを描くのは ui パートですが",
		],
		[
			"a page without the page capability",
			(m) => m.parts.ui.capabilities.shift(),
			`parts.ui.capabilities: ページには ui パートの "page" capability が必要です`,
		],
		[
			"page declared with no page",
			(m) => delete m.page,
			`parts.ui.capabilities: "page" を宣言していますが、マニフェストに page がありません`,
		],
		[
			"a page event, which is implied",
			(m) => m.activation.unshift("page"),
			`activation[0]: "page" は書かなくても含まれます。どの拡張機能もページが開かれたときやコマンドが実行されたときに起動します。削除してください（activation に書くのは、それより早く起動させるもの: startup、language:<id>）`,
		],
		[
			"a command event, which is implied",
			(m) => m.activation.push("command"),
			`activation[2]: "command" は書かなくても含まれます。どの拡張機能もページが開かれたときやコマンドが実行されたときに起動します。削除してください`,
		],
		[
			"an unknown event",
			(m) => m.activation.push("onStartupFinished"),
			`activation[2]: "onStartupFinished" は activation のイベントではありません（使えるもの: startup、language:<id>）`,
		],
		[
			"a lower-case ex command",
			(m) => {
				m.editor = true;
				m.command.ex = "docker";
			},
			"command.ex: ex コマンドの名前",
		],
		[
			"an ex command of an extension that is not an Editor extension",
			(m) => (m.command.ex = "Docker"),
			'command.ex: ex コマンドを足せるのはエディタの拡張機能（"editor": true）だけです。command.palette を使ってください',
		],
		[
			"a command part that is absent",
			(m) => (m.command.part = "toolchain"),
			"command.part: toolchain パートを指定していますが、そのパートはありません",
		],
		[
			"a secret for an absent part",
			(m) => (m.secrets[0].part = "toolchain"),
			"secrets[0].part: 拡張機能のパートのどれかを指定してください",
		],
		[
			"a secret for a part without secrets",
			(m) => (m.secrets[0].part = "machine"),
			`secrets[0].part: machine パートは "secrets" を宣言していません`,
		],
		[
			"secrets with no slot",
			(m) => (m.secrets = []),
			`parts.ui.capabilities: "secrets" を宣言していますが、ui パートを指定するスロットがありません`,
		],
		[
			"a repeated slot",
			(m) => m.secrets.push({ ...m.secrets[0] }),
			`secrets[1].slot: "token" が重複しています`,
		],
		[
			"a setting's default of another type",
			(m) => (m.settings.interval.default = 1.5),
			"settings.interval.default: integer にしてください",
		],
		[
			"a setting without its scope (there is no default)",
			(m) => delete m.settings.interval.scope,
			"settings.interval.scope: person か workspace にしてください（人だけが設定するか、ワークスペース自身のファイルでも設定できるか）",
		],
		[
			"a server's personOnly key with an empty part",
			(m) =>
				(m.parts.ui.servers = [
					{
						id: "copilot",
						command: ["copilot"],
						languages: ["*"],
						personOnly: ["http."],
					},
				]),
			"parts.ui.servers[0].personOnly[0]: 設定のキー（ドット区切りで、空の部分がないもの）にしてください",
		],
		[
			"a setting of an unknown type",
			(m) => (m.settings.interval.type = "array"),
			"settings.interval.type: string、integer、number、boolean のどれかにしてください",
		],
		[
			"languages with no server",
			(m) => m.parts.machine.capabilities.push("languages"),
			`parts.machine.capabilities: "languages" が届くのはこのパート自身のサーバーですが、サーバーを 1 つも宣言していません`,
		],
		[
			"a server with no languages",
			(m) =>
				(m.parts.machine.servers = [
					{ id: "ra", command: ["ra"], languages: [] },
				]),
			"parts.machine.servers[0].languages: 言語を 1 つ以上指定してください",
		],
		[
			"a server's ${extension} word climbing out with ..",
			(m) =>
				(m.parts.machine.servers = [
					{
						id: "ra",
						command: ["${extension}/bin/../../elsewhere/ra"],
						languages: ["rust"],
					},
				]),
			"parts.machine.servers[0].command[0]: ${extension} に `..` を付けています。拡張機能のディレクトリの外に出るおそれがあります",
		],
		[
			"a server id twice",
			(m) => {
				m.parts.machine.servers = [
					{ id: "ra", command: ["ra"], languages: ["rust"] },
				];
				m.parts.ui.servers = [
					{ id: "ra", command: ["ra"], languages: ["rust"] },
				];
			},
			`parts.machine.servers: サーバー "ra" は ui パートでも宣言されています`,
		],
		[
			"a server's options naming an unknown variable",
			(m) =>
				(m.parts.ui.servers = [
					{
						id: "copilot",
						command: ["copilot"],
						languages: ["*"],
						initializationOptions: { editorInfo: { version: "${version}" } },
					},
				]),
			"parts.ui.servers[0].initializationOptions.editorInfo.version: ${version} は使えません。使えるのは ${devhub.version} と ${extension.version} です",
		],
		[
			"a server's settings not an object",
			(m) =>
				(m.parts.ui.servers = [
					{
						id: "copilot",
						command: ["copilot"],
						languages: ["*"],
						settings: [],
					},
				]),
			"parts.ui.servers[0].settings: オブジェクトにしてください",
		],
		[
			"host.fs with nothing declared",
			(m) => m.parts.ui.capabilities.push("host.fs"),
			`parts.ui.host.fs: "host.fs" が届くのはここで宣言したものだけですが、何も宣言されていません`,
		],
		[
			"host paths without host.fs",
			(m) => (m.parts.ui.host = { fs: { read: ["~/x"] } }),
			`parts.ui.host.fs: "host.fs" が届く先を宣言していますが、このパートは "host.fs" を宣言していません`,
		],
		[
			"a host path that is relative",
			(m) => {
				m.parts.ui.capabilities.push("host.fs");
				m.parts.ui.host = { fs: { read: ["x"] } };
			},
			"parts.ui.host.fs.read[0]: この Mac のパス",
		],
		[
			"a host origin with a path",
			(m) => {
				m.parts.ui.capabilities.push("host.net");
				m.parts.ui.host = { net: ["https://a.example/x"] };
			},
			"parts.ui.host.net[0]: https://api.github.com のようなオリジンにしてください",
		],
		[
			"a setting's scopes without global",
			(m) => {
				m.settings.interval.scopes = ["language"];
			},
			"settings.interval.scopes: global を含めてください",
		],
		[
			"a setting's window scope",
			(m) => {
				m.settings.interval.scopes = ["global", "window"];
			},
			'settings.interval.scopes: "window" は範囲ではありません（使える範囲: global, language, buffer）',
		],
		[
			"a server's gate that is no setting of its own",
			(m) => {
				m.parts.ui.servers = [
					{
						id: "s",
						command: ["s"],
						languages: ["*"],
						enabledBy: "nope",
					},
				];
			},
			'parts.ui.servers[0].enabledBy: "nope" を指定していますが、この拡張機能の設定ではありません',
		],
		[
			"a server's gate that is not a boolean",
			(m) => {
				m.parts.ui.servers = [
					{
						id: "s",
						command: ["s"],
						languages: ["*"],
						enabledBy: "interval",
					},
				];
			},
			"parts.ui.servers[0].enabledBy: interval を指定していますが、boolean の設定ではありません",
		],
		[
			"a server's status command that is no palette entry",
			(m) => {
				m.parts.ui.servers = [
					{
						id: "s",
						command: ["s"],
						languages: ["*"],
						statusCommand: "dashboard",
					},
				];
			},
			`parts.ui.servers[0].statusCommand: "dashboard" を指定していますが、この拡張機能の command.palette の id ではありません`,
		],
		[
			"a server's status page with a status command too",
			(m) => {
				m.parts.ui.servers = [
					{
						id: "s",
						command: ["s"],
						languages: ["*"],
						statusCommand: "open",
						statusPage: true,
					},
				];
			},
			"parts.ui.servers[0].statusPage: statusCommand と同時には指定できません",
		],
		[
			"a server's status page in an extension with no page",
			(m) => {
				delete (m as { page?: unknown }).page;
				m.parts.ui.servers = [
					{ id: "s", command: ["s"], languages: ["*"], statusPage: true },
				];
			},
			"parts.ui.servers[0].statusPage: この拡張機能には page がありません",
		],
	])("refuses %s", (_what, change, expected) => {
		expect(refusals(change).join("\n")).toContain(expected);
	});

	it("takes ${git} as a whole fs.read entry", () => {
		const draft = structuredClone(docker()) as Draft;
		draft.parts.machine.node.fs.read = ["${root}", "${git}"];
		expect(valid(draft).parts.machine?.node?.fs.read).toEqual([
			"${root}",
			"${git}",
		]);
	});

	it("reports every problem, not only the first", () => {
		expect(
			refusals((m) => {
				m.name = "";
				m.parts.ui.main = "/x";
				m.page.placement = "side";
			}),
		).toHaveLength(3);
	});
});

describe("an extension's settings in the settings tree", () => {
	const manifest = () => {
		const draft = structuredClone(docker()) as Draft;
		draft.settings.proxy = {
			scope: "person",
			type: "string",
			default: "",
			description: "a proxy",
		};
		draft.parts.ui.servers = [
			{
				id: "copilot",
				command: ["copilot"],
				languages: ["*"],
				personOnly: ["http", "github-enterprise"],
			},
		];
		return valid(draft);
	};

	it("tells the merge each setting's key and type, and what only the person sets", () => {
		expect(extensionTreeRules([manifest()])).toEqual({
			personOnly: ["docker.proxy", "http", "github-enterprise"],
			declared: [
				{
					key: "docker.interval",
					schema: {
						type: "number",
						integer: true,
						description: "Poll while shown, ms",
					},
					language: false,
				},
				{
					key: "docker.proxy",
					schema: { type: "string", description: "a proxy" },
					language: false,
				},
			],
		});
	});

	it("reads a part's settings under the extension's name, else the default", () => {
		const none = { global: {}, languages: {} };
		expect(
			extensionPartSettings(
				manifest(),
				{ docker: { interval: 250 }, other: { proxy: "x" } },
				none,
			),
		).toEqual({ global: { interval: 250, proxy: "" }, languages: {} });
		expect(extensionPartSettings(manifest(), {}, none)).toEqual({
			global: { interval: 5000, proxy: "" },
			languages: {},
		});
	});
	it("reads a language's values, this run's over the files', for a setting that admits the language scope", () => {
		const draft = structuredClone(docker()) as Draft;
		draft.settings.enabled = {
			scope: "person",
			scopes: ["global", "language", "buffer"],
			type: "boolean",
			default: true,
			description: "on",
		};
		const declared = valid(draft);
		expect(
			extensionPartSettings(
				declared,
				{
					docker: { enabled: false, interval: 9 },
					language: {
						typescript: { docker: { enabled: true, interval: 1 } },
						markdown: { docker: { enabled: true } },
					},
				},
				{
					global: {},
					languages: { markdown: { "docker.enabled": false } },
				},
			),
		).toEqual({
			global: { interval: 9, enabled: false },
			// `interval` admits no language scope: its language value is not read.
			languages: {
				typescript: { enabled: true },
				markdown: { enabled: false },
			},
		});
	});

	it("declares each setting as DevHub's are, keyed by the extension's name, with its scopes", () => {
		const draft = structuredClone(docker()) as Draft;
		draft.settings.enabled = {
			scope: "person",
			scopes: ["global", "language", "buffer"],
			type: "boolean",
			default: true,
			description: "on",
		};
		expect(extensionSettingDeclarations([valid(draft)])).toEqual([
			{
				key: "docker.interval",
				schema: {
					type: "number",
					integer: true,
					description: "Poll while shown, ms",
				},
				default: 5000,
				scopes: ["global"],
				description: "Poll while shown, ms",
			},
			{
				key: "docker.enabled",
				schema: { type: "boolean", description: "on" },
				default: true,
				scopes: ["global", "language", "buffer"],
				description: "on",
			},
		]);
	});
});

describe("what a manifest means", () => {
	it("counts a ui part's server as host.exec", () => {
		const manifest = valid({
			...docker(),
			parts: {
				...(docker().parts as object),
				ui: {
					main: "dist/ui.js",
					capabilities: ["page", "languages", "secrets"],
					servers: [
						{
							id: "copilot",
							command: ["node", "server/main.js"],
							languages: ["typescript"],
						},
					],
				},
			},
		});
		expect(effectiveCapabilities("ui", manifest.parts.ui!)).toContain(
			"host.exec",
		);
		expect(
			effectiveCapabilities("machine", manifest.parts.machine!),
		).not.toContain("host.exec");
	});

	it("activates the part that handles each event", () => {
		const sample = parseManifest(readFileSync(SAMPLE, "utf8"));
		if (!sample.ok) throw new Error("sample");
		// Implied: the sample lists neither.
		expect(sample.manifest.activation).not.toContain("page");
		expect(partsForEvent(sample.manifest, "page")).toEqual(["ui"]);
		expect(partsForEvent(sample.manifest, "command")).toEqual(["ui"]);
		expect(partsForEvent(sample.manifest, "language:rust")).toEqual([
			"toolchain",
		]);
		// Not among its events.
		expect(partsForEvent(sample.manifest, "startup")).toEqual([]);
		const manifest = valid(docker());
		expect(partsForEvent(manifest, "startup")).toEqual(["ui", "machine"]);
		// No server takes rust: every part.
		expect(partsForEvent(manifest, "language:rust")).toEqual(["ui", "machine"]);
	});

	it("takes a manifest with no activation: it starts when it is used, and not before", () => {
		const draft = docker();
		delete draft.activation;
		const manifest = valid(draft);
		expect(manifest.activation).toEqual([]);
		expect(partsForEvent(manifest, "page")).toEqual(["ui"]);
		expect(partsForEvent(manifest, "command")).toEqual(["ui"]);
		expect(partsForEvent(manifest, "startup")).toEqual([]);
		expect(partsForEvent(manifest, "language:rust")).toEqual([]);
		// No page, no command: neither event starts anything.
		const bare = valid({
			...draft,
			page: undefined,
			command: undefined,
			parts: {
				machine: { main: "dist/machine.js", capabilities: [] },
			},
			secrets: [],
		});
		expect(partsForEvent(bare, "page")).toEqual([]);
		expect(partsForEvent(bare, "command")).toEqual([]);
	});
});

describe("per-host grants", () => {
	const manifest = valid({
		...docker(),
		parts: {
			...(docker().parts as object),
			machine: {
				main: "dist/machine.js",
				capabilities: ["clipboard.read", "ui.read"],
			},
			toolchain: { main: "dist/toolchain.js", capabilities: ["agents.send"] },
		},
	});

	it("places each part", () => {
		const ssh = { kind: "ssh", host: "build-box" } as const;
		const local = { kind: "local" } as const;
		expect(partPlace("ui", ssh, true)).toEqual({ kind: "local" });
		expect(partPlace("machine", local, true)).toEqual({ kind: "local" });
		expect(partPlace("toolchain", local, false)).toEqual({ kind: "local" });
		expect(partPlace("toolchain", local, true)).toEqual({
			kind: "remote",
			hostKey: "local/toolchain",
		});
		expect(partPlace("machine", ssh, true)).toEqual({
			kind: "remote",
			hostKey: "build-box",
		});
		expect(partPlace("toolchain", ssh, false)).toEqual({
			kind: "remote",
			hostKey: "build-box",
		});
		expect(partPlace("toolchain", ssh, true)).toEqual({
			kind: "remote",
			hostKey: "build-box/toolchain",
		});
	});

	it("reads the table and checks it against the manifest", () => {
		const { grants, problems } = parseHostGrants({
			"build-box": ["clipboard.read", "ui.read"],
			"build-box/toolchain": ["agents.send", "secrets"],
			"local/toolchain": [],
		});
		expect(problems).toEqual([]);
		expect(
			checkHostGrants(manifest, grants).map((p) => `${p.path}: ${p.message}`),
		).toEqual([
			`hosts."build-box"[1]: "ui.read" は許可のときに与えられます。ホストごとに与えるのは、ホストによって変わる capability だけです`,
			`hosts."build-box/toolchain"[1]: "docker" の toolchain パートは "secrets" を宣言していないため、何も与えません`,
		]);
	});

	it("refuses keys and names that are not grants", () => {
		const { problems } = parseHostGrants({
			local: ["clipboard.read"],
			"a/b": [],
			"build-box": ["fs"],
			x: "clipboard.read",
		});
		expect(problems.map((p) => p.path)).toEqual([
			`hosts."local"`,
			`hosts."a/b"`,
			`hosts."build-box"[0]`,
			`hosts."x"`,
		]);
	});

	it("grants a host-sensitive capability to a remote part only by its host's line", () => {
		const machine = manifest.parts.machine!;
		const { grants } = parseHostGrants({ "build-box": ["clipboard.read"] });
		const remote = { kind: "remote", hostKey: "other" } as const;
		expect(
			grantedAt(
				"machine",
				machine,
				"clipboard.read",
				{ kind: "local" },
				new Map(),
			),
		).toEqual({ granted: true });
		expect(grantedAt("machine", machine, "ui.read", remote, new Map())).toEqual(
			{ granted: true },
		);
		expect(
			grantedAt("machine", machine, "clipboard.read", remote, grants),
		).toEqual({
			granted: false,
			hostsLine: `"other" = ["clipboard.read"]`,
		});
		expect(
			grantedAt(
				"machine",
				machine,
				"clipboard.read",
				{ kind: "remote", hostKey: "build-box" },
				grants,
			),
		).toEqual({ granted: true });
		// Not declared: nothing grants it.
		expect(
			grantedAt("machine", machine, "terminal", { kind: "local" }, grants),
		).toEqual({ granted: false });
	});
});

describe("the API as messages", () => {
	it("gates every capability by some member, and host-sensitive ones are capabilities", () => {
		const gated = new Set(
			Object.values(API_MEMBERS).map((member) => member.capability),
		);
		for (const capability of CAPABILITIES)
			expect(gated.has(capability), capability).toBe(true);
		for (const capability of HOST_SENSITIVE)
			expect(CAPABILITIES).toContain(capability);
	});

	it("answers every broker message to a member that registers or subscribes", () => {
		for (const [name, message] of Object.entries(BROKER_MESSAGES)) {
			if (message.for === null) continue;
			const member = API_MEMBERS[message.for];
			expect(["register", "subscribe", "local", "call"], name).toContain(
				member.kind,
			);
		}
		const answered = new Set(
			Object.values(BROKER_MESSAGES).map((message) => message.for),
		);
		for (const [name, member] of Object.entries(API_MEMBERS)) {
			if (member.kind === "subscribe" || member.kind === "register") {
				expect(answered.has(name as never), name).toBe(true);
			}
		}
	});
});

describe("no when on the extension side", () => {
	const NO_WHEN =
		"マニフェストにはもう書けません。ページは人が開いたときに表示され（show_page:<owner/repo>、専用のペーン）、パレットの項目は拡張機能が動く場所ならどこでも並びます。削除してください";

	it("refuses files, a page's when and a palette entry's when, naming the fix", () => {
		expect(
			refusals((m) => {
				m.files = { dockerfile: { glob: ["**/Dockerfile"] } };
				m.page.when = { workspaceHas: "dockerfile" };
				m.command.palette[0].when = { workspaceHas: "dockerfile" };
			}),
		).toEqual([
			`files: ${NO_WHEN}`,
			`page.when: ${NO_WHEN}`,
			`command.palette[0].when: ${NO_WHEN}`,
		]);
	});

	it("takes a server's status command that names a palette entry", () => {
		const draft = structuredClone(docker()) as Draft;
		draft.parts.ui.servers = [
			{ id: "s", command: ["s"], languages: ["*"], statusCommand: "open" },
		];
		expect(valid(draft).parts.ui?.servers[0]?.statusCommand).toBe("open");
	});

	it("takes a server's status page in an extension that has a page", () => {
		const draft = structuredClone(docker()) as Draft;
		draft.parts.ui.servers = [
			{ id: "s", command: ["s"], languages: ["*"], statusPage: true },
		];
		const server = valid(draft).parts.ui?.servers[0];
		expect(server?.statusPage).toBe(true);
		expect(server?.statusCommand).toBeUndefined();
	});

	it("shows a page and lists a palette entry with no condition", () => {
		const manifest = valid(docker());
		expect(manifest.page).toEqual({
			title: "Docker",
			icon: "container",
		});
		expect(manifest.command?.palette).toEqual([
			{ id: "open", title: "Docker: Show Containers" },
		]);
	});

	it("takes command.task entries beside the command line's, in their order", () => {
		const draft = docker() as Draft;
		draft.command.task = [
			{
				id: "diff",
				title: "差分を開く",
				key: "d",
				when: { taskHas: "workspace" },
			},
			{ id: "pr", title: "PR を見る", when: { taskHas: "pr" } },
			{ id: "plain", title: "Plain" },
		];
		expect(valid(draft).command?.task).toEqual([
			{
				id: "diff",
				title: "差分を開く",
				key: "d",
				when: { taskHas: "workspace" },
			},
			{ id: "pr", title: "PR を見る", when: { taskHas: "pr" } },
			{ id: "plain", title: "Plain" },
		]);
	});

	it("takes command.fileTree entries, with a row's kind as their when", () => {
		const draft = docker() as Draft;
		draft.command.fileTree = [
			{ id: "lint", title: "Lint" },
			{ id: "build", title: "Build here", when: { pathIs: "folder" } },
		];
		expect(valid(draft).command?.fileTree).toEqual([
			{ id: "lint", title: "Lint" },
			{ id: "build", title: "Build here", when: { pathIs: "folder" } },
		]);
	});

	it("refuses a file tree entry whose id is taken or whose when is another", () => {
		expect(
			refusals((m) => {
				m.command.task = [{ id: "diff", title: "Diff" }];
				m.command.fileTree = [
					{ id: "open", title: "Open" },
					{ id: "diff", title: "Diff" },
					{ id: "x", title: "X", when: { pathIs: "link" } },
				];
			}),
		).toEqual([
			"command.fileTree[0].id: open はこのマニフェストの command.palette、command.task か command.fileTree で既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです",
			"command.fileTree[1].id: diff はこのマニフェストの command.palette、command.task か command.fileTree で既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです",
			"command.fileTree[2].when.pathIs: file か folder にしてください",
		]);
	});

	it("refuses a task entry's reserved or repeated key, an id the command line has, and another when", () => {
		expect(
			refusals((m) => {
				m.command.task = [
					{ id: "a", title: "A", key: "t" },
					{ id: "b", title: "B", key: "d" },
					{ id: "c", title: "C", key: "d" },
					{ id: "open", title: "Open" },
					{ id: "e", title: "E", key: "Enter" },
					{ id: "f", title: "F", when: { taskHas: "issue" } },
					{ id: "g", title: "G", when: { workspaceHas: "x" } },
				];
			}),
		).toEqual([
			"command.task[0].key: t はタスクの操作欄が使うキーです",
			"command.task[2].key: d は既に別の command.task の項目のキーです",
			"command.task[3].id: open はこのマニフェストの command.palette か command.task で既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです",
			"command.task[4].key: 英小文字か数字 1 文字にしてください",
			"command.task[5].when.taskHas: workspace か pr にしてください",
			"command.task[6].when.workspaceHas: ここに置けるキーではありません（置けるキー: taskHas）",
			"command.task[6].when.taskHas: workspace か pr にしてください",
		]);
		expect(
			refusals((m) => {
				m.command.task = { id: "a" };
			}),
		).toEqual([
			"command.task: { id, title, key?, when? } のリストにしてください",
		]);
	});
});
