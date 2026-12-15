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
			`apiVersion: "docker" is written for DevHub's extension API 2, and this DevHub has API 4: it needs a release written for API 4`,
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
			/^manifest is not JSON: /u,
		);
	});

	it.each<[string, (m: Draft) => void, string]>([
		[
			"an unknown top-level key",
			(m) => (m.contributes = {}),
			"contributes: is not a key here",
		],
		["a bad name", (m) => (m.name = "Docker"), "name: must be lower case"],
		["a bad version", (m) => (m.version = "v1"), "version: must be a version"],
		["no parts", (m) => (m.parts = {}), "parts: must have at least one part"],
		[
			"an unknown role",
			(m) => (m.parts.wasm = { main: "a.wasm" }),
			"parts.wasm: is not a key here",
		],
		[
			"an unknown part key",
			(m) => (m.parts.machine.kind = "wasm"),
			"parts.machine.kind: is not a key here",
		],
		[
			"node on a ui part",
			(m) => (m.parts.ui.node = { worker: true }),
			"parts.ui.node: a ui part has no Node",
		],
		[
			"an unknown node key",
			(m) => (m.parts.machine.node.network = true),
			"parts.machine.node.network: is not a key here",
		],
		[
			"a node flag that is not a boolean",
			(m) => (m.parts.machine.node.worker = "yes"),
			"parts.machine.node.worker: must be true or false",
		],
		[
			"an unknown capability",
			(m) => m.parts.machine.capabilities.push("fs"),
			`parts.machine.capabilities[4]: "fs" is not a capability`,
		],
		[
			"page on a machine part",
			(m) => m.parts.machine.capabilities.push("page"),
			`parts.machine.capabilities[4]: "page" is a ui part's only`,
		],
		[
			"a repeated capability",
			(m) => m.parts.machine.capabilities.push("terminal"),
			`parts.machine.capabilities[4]: repeats "terminal"`,
		],
		[
			"an absolute main",
			(m) => (m.parts.ui.main = "/etc/x.js"),
			"parts.ui.main: must be a path inside the extension",
		],
		[
			"a main with ..",
			(m) => (m.parts.ui.main = "dist/../../x.js"),
			"parts.ui.main: must be a path inside the extension",
		],
		[
			"an unknown variable",
			(m) => (m.parts.machine.node.fs.read = ["${home}/x"]),
			"parts.machine.node.fs.read[0]: names ${home}",
		],
		[
			"${git} inside a path",
			(m) => (m.parts.machine.node.fs.read = ["${git}/refs"]),
			"parts.machine.node.fs.read[0]: ${git} is only a whole entry of node.fs.read",
		],
		[
			"${git} to write",
			(m) => (m.parts.machine.node.fs.write = ["${git}"]),
			"parts.machine.node.fs.write[0]: ${git} is only a whole entry of node.fs.read",
		],
		[
			"a relative place path",
			(m) => (m.parts.machine.node.fs.write = ["target"]),
			"parts.machine.node.fs.write[0]: must be absolute",
		],
		[
			"a program by a relative path",
			(m) => (m.parts.machine.node.exec = ["bin/core"]),
			"parts.machine.node.exec[0]: must be absolute",
		],
		[
			"a page's placement (one placement: a pane of its own)",
			(m) => (m.page.placement = "editor"),
			"page.placement: is not a manifest's any more: a page has one placement, a pane of its own, opened by show_page:<owner/repo> (or the extension's ex command) right of the focused pane; remove it",
		],
		[
			"a chord in the manifest (keys are the person's, decision 13)",
			(m) => (m.page.chord = "Cmd+r"),
			"page.chord: is not a key here",
		],
		[
			"an editor marker that is not a boolean",
			(m) => (m.editor = "yes"),
			"editor: must be true or false",
		],
		[
			"a page with no ui part",
			(m) => delete m.parts.ui,
			"page: a page is drawn by a ui part",
		],
		[
			"a page without the page capability",
			(m) => m.parts.ui.capabilities.shift(),
			`parts.ui.capabilities: the page needs the ui part's "page" capability`,
		],
		[
			"page declared with no page",
			(m) => delete m.page,
			`parts.ui.capabilities: "page" is declared, and the manifest has no page`,
		],
		[
			"a page event, which is implied",
			(m) => m.activation.unshift("page"),
			`activation[0]: "page" is implied: every extension starts when its page is opened or one of its commands runs; remove it (activation lists only what starts it earlier: startup, language:<id>)`,
		],
		[
			"a command event, which is implied",
			(m) => m.activation.push("command"),
			`activation[2]: "command" is implied: every extension starts when its page is opened or one of its commands runs; remove it`,
		],
		[
			"an unknown event",
			(m) => m.activation.push("onStartupFinished"),
			`activation[2]: "onStartupFinished" is not an activation event (startup, language:<id>)`,
		],
		[
			"a lower-case ex command",
			(m) => {
				m.editor = true;
				m.command.ex = "docker";
			},
			"command.ex: must be an ex command's name",
		],
		[
			"an ex command of an extension that is not an Editor extension",
			(m) => (m.command.ex = "Docker"),
			'command.ex: only an Editor extension ("editor": true) may add an ex command; use command.palette',
		],
		[
			"a command part that is absent",
			(m) => (m.command.part = "toolchain"),
			"command.part: names the toolchain part, and there is none",
		],
		[
			"a secret for an absent part",
			(m) => (m.secrets[0].part = "toolchain"),
			"secrets[0].part: must name one of the extension's parts",
		],
		[
			"a secret for a part without secrets",
			(m) => (m.secrets[0].part = "machine"),
			`secrets[0].part: the machine part does not declare "secrets"`,
		],
		[
			"secrets with no slot",
			(m) => (m.secrets = []),
			`parts.ui.capabilities: "secrets" is declared, and no slot names the ui part`,
		],
		[
			"a repeated slot",
			(m) => m.secrets.push({ ...m.secrets[0] }),
			`secrets[1].slot: repeats "token"`,
		],
		[
			"a setting's default of another type",
			(m) => (m.settings.interval.default = 1.5),
			"settings.interval.default: must be a integer",
		],
		[
			"a setting without its scope (there is no default)",
			(m) => delete m.settings.interval.scope,
			"settings.interval.scope: must be person or workspace: whether only the person sets it, or a Workspace's own files may too",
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
			"parts.ui.servers[0].personOnly[0]: must be a settings key (dotted, no empty part)",
		],
		[
			"a setting of an unknown type",
			(m) => (m.settings.interval.type = "array"),
			"settings.interval.type: must be string, integer, number or boolean",
		],
		[
			"languages with no server",
			(m) => m.parts.machine.capabilities.push("languages"),
			`parts.machine.capabilities: "languages" reaches the part's own servers, and it declares none`,
		],
		[
			"a server with no languages",
			(m) =>
				(m.parts.machine.servers = [
					{ id: "ra", command: ["ra"], languages: [] },
				]),
			"parts.machine.servers[0].languages: must name at least one language",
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
			"parts.machine.servers[0].command[0]: names ${extension} with a `..`, which may leave the extension's directory",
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
			`parts.machine.servers: server "ra" is declared by the ui part too`,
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
			"parts.ui.servers[0].initializationOptions.editorInfo.version: names ${version}; only ${devhub.version} and ${extension.version} are known",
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
			"parts.ui.servers[0].settings: must be an object",
		],
		[
			"host.fs with nothing declared",
			(m) => m.parts.ui.capabilities.push("host.fs"),
			`parts.ui.host.fs: "host.fs" reaches only what is declared here, and nothing is`,
		],
		[
			"host paths without host.fs",
			(m) => (m.parts.ui.host = { fs: { read: ["~/x"] } }),
			`parts.ui.host.fs: declares what "host.fs" reaches, and the part does not declare "host.fs"`,
		],
		[
			"a host path that is relative",
			(m) => {
				m.parts.ui.capabilities.push("host.fs");
				m.parts.ui.host = { fs: { read: ["x"] } };
			},
			"parts.ui.host.fs.read[0]: must be a path on this Mac",
		],
		[
			"a host origin with a path",
			(m) => {
				m.parts.ui.capabilities.push("host.net");
				m.parts.ui.host = { net: ["https://a.example/x"] };
			},
			"parts.ui.host.net[0]: must be an origin",
		],
		[
			"a setting's scopes without global",
			(m) => {
				m.settings.interval.scopes = ["language"];
			},
			"settings.interval.scopes: must include global",
		],
		[
			"a setting's window scope",
			(m) => {
				m.settings.interval.scopes = ["global", "window"];
			},
			'settings.interval.scopes: "window" is not a scope (global, language, buffer)',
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
			'parts.ui.servers[0].enabledBy: names "nope", which is not one of this extension\'s settings',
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
			"parts.ui.servers[0].enabledBy: names interval, which is not a boolean",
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
			`parts.ui.servers[0].statusCommand: names "dashboard", which is not one of this extension's command.palette ids`,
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
			`hosts."build-box"[1]: "ui.read" is granted at approval; a host grants only host-sensitive capabilities`,
			`hosts."build-box/toolchain"[1]: no toolchain part of "docker" declares "secrets"; it grants nothing`,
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
		"is not a manifest's any more: a page is shown when the person opens it (show_page:<owner/repo>, a pane of its own), and a palette entry is listed wherever the extension runs; remove it";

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
			"command.task[0].key: t is the task action area's own key",
			"command.task[2].key: d is already another command.task entry's key",
			"command.task[3].id: open is already a subcommand of this manifest's command.palette or command.task: one id runs one subcommand",
			"command.task[4].key: must be one lower-case letter or digit",
			"command.task[5].when.taskHas: must be workspace or pr",
			"command.task[6].when.workspaceHas: is not a key here (taskHas)",
			"command.task[6].when.taskHas: must be workspace or pr",
		]);
		expect(
			refusals((m) => {
				m.command.task = { id: "a" };
			}),
		).toEqual(["command.task: must be a list of { id, title, key?, when? }"]);
	});
});
