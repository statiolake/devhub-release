import { CANCELLED, lineTyped, rowPicked } from "../../ipc/quickPick.js";
import { MAX_LINK_LENGTH } from "../../model/devhubLink.js";
import { anExtension, aWorkspaceId } from "../../model/ids.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import { aBrokerExtension } from "../../ipc/extensionBroker.testKit.js";
import { readFileSync } from "node:fs";
import type { Capability } from "../../../../../packages/extension-api/devhub.js";
import type {
	BrokerExtension,
	OpenWorkspaceInfo,
} from "../../ipc/extensionBroker.js";
import { RPC_ERRORS } from "../../ipc/extensionHost.js";
import {
	API_MEMBERS,
	type ApiMember,
} from "../../model/extensions/apiMembers.js";
import type { PartPlace } from "../../model/extensions/capabilities.js";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";
import { publishedThemeOf } from "../../model/publishedTheme.js";
import { ThemeCatalog } from "../../model/themes/theme.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import type { FileAsk, FileFound } from "../runtime/wholeFile.js";
import { ExtensionServices, type ExtensionServicesPorts } from "./services.js";

import { ExtensionSecrets } from "./secrets.js";
import { ExtensionStorage } from "./storage.js";
import { anAct, questionsFor } from "../questions/questions.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { IDENTITY_PATH_MAP, pathMapFromMounts } from "../runtime/pathMap.js";
import { resolverWith } from "../secrets/resolver.testKit.js";
import { aManifest } from "../../model/extensions/manifest.testKit.js";
import type { JsonValue } from "../../model/jsonValue.js";

const W1 = aWorkspaceId("f0000000-0000-4000-8000-000000000001");
const W2 = aWorkspaceId("f0000000-0000-4000-8000-000000000002");

const PICKED = {
	url: "https://app.example.test/settings",
	title: "Settings",
	selector: '[data-testid="save"]',
	xpath: "/html/body/button",
	tag: "button",
	text: "Save",
	box: { x: 100, y: 120, width: 140, height: 40 },
};

const info: OpenWorkspaceInfo = {
	id: W1,
	label: "app",
	folder: "/Users/me/app",
	machine: { kind: "local" },
};

/** An extension whose every part has `capabilities`, approved, and `grants` away from this Mac. */
function sample(
	capabilities: readonly Capability[],
	grants: BrokerExtension["grants"] = [],
): BrokerExtension {
	const part = (name: string) => ({ main: `dist/${name}.js`, capabilities });
	const parsed = aManifest({
		parts: {
			ui: part("ui"),
			machine: part("machine"),
			toolchain: part("toolchain"),
		},
	});
	return aBrokerExtension({
		repository: anExtension("me/sample"),
		manifest: parsed,
		approved: {
			ui: capabilities,
			machine: capabilities,
			toolchain: capabilities,
		},
		grants,
		directory: "/ext",
	});
}

const directory = makeTempDir("devhub-storage-");

function make(
	over: Partial<Omit<ExtensionServicesPorts, "secrets" | "storage">> = {},
	mounts: readonly (readonly [string, string])[] | null = [
		["/Users/me/app", "/workspace"],
		["/Users/me/shared", "/shared"],
	],
) {
	const said: string[] = [];
	const opened: string[] = [];
	const followed: string[] = [];
	const picks: unknown[] = [];
	const terminals: unknown[] = [];
	// A container that mounts the folder and one more, or with `mounts`
	// `null` none: the machine is the toolchain.
	const toolchain = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
		paths:
			mounts === null
				? IDENTITY_PATH_MAP
				: pathMapFromMounts(
						mounts.map(([source, destination]) => ({
							type: "bind",
							source,
							destination,
						})),
					),
	});
	// One file of the folder is a link out of it, and one a link inside it.
	const links = new Map([
		["/Users/me/app/out.txt", "/Users/me/.netrc"],
		["/Users/me/app/linked.rs", "/Users/me/app/src/real.rs"],
	]);
	const machine = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
		stat: (p: string) =>
			Promise.resolve(
				/\/(?:gone|nowhere|new)(?:\/|$)/u.test(p) ? "absent" : "file",
			),
		realpath: (p: string) =>
			Promise.resolve(
				links.get(p) ??
					p
						.replace(/^\/alias(?=\/|$)/u, "/Users/me/app")
						.replace(/^\/users(?=\/)/iu, "/Users"),
			),
		deepestExisting: undefined,
		linkAt: (p: string) =>
			Promise.resolve(p === "/Users/me/app/gone" ? "../nowhere" : undefined),
		readFile: (p: string, ask: FileAsk): Promise<FileFound> => {
			switch (posix.basename(p)) {
				case "huge.log":
					return Promise.resolve({ kind: "large", bytes: ask.atMost + 1 });
				case "none.rs":
					return Promise.resolve({ kind: "absent" });
				case "image.png":
					return Promise.resolve({
						kind: "bytes",
						bytes: Buffer.from([0x89, 0x50, 0]),
					});
				default:
					return Promise.resolve({
						kind: "bytes",
						bytes: Buffer.from(`on disk: ${p}`),
					});
			}
		},
	});
	const sent: string[] = [];
	const opens: unknown[] = [];
	const attached: unknown[] = [];
	const shown: unknown[] = [];
	const kept = new Map<string, string>();
	const ports: ExtensionServicesPorts = {
		secrets: new ExtensionSecrets(
			resolverWith({
				store: {
					label: "file",
					get: (ref) => Promise.resolve(kept.get(ref.uri)),
					whyAbsent: () => Promise.resolve(undefined),
					has: (ref) => Promise.resolve(kept.has(ref.uri)),
				},
			}),
			{
				set: (ref, value) => {
					kept.set(ref.uri, value);
					return Promise.resolve();
				},
			},
			{ look: () => ({ records: [], unread: undefined }) },
		),
		storage: new ExtensionStorage(directory),
		settings: {
			get: (workspaceId, section) =>
				Promise.resolve(`${workspaceId}:${section ?? "all"}`),
			set: (workspaceId, key, value) => {
				said.push(
					`set:${workspaceId}:${key}:${value === undefined ? "removed" : JSON.stringify(value)}`,
				);
				return Promise.resolve();
			},
		},
		agentBeside: (workspaceId) =>
			workspaceId === "f0000000-0000-4000-8000-000000000001"
				? { id: "30000000-0000-4000-8000-000000000001", name: "Claude" }
				: undefined,
		agentsOf: (workspaceId) =>
			workspaceId === "f0000000-0000-4000-8000-000000000001"
				? [
						{ id: "30000000-0000-4000-8000-000000000001", name: "Claude" },
						{ id: "30000000-0000-4000-8000-000000000002", name: "Codex" },
					]
				: [],
		workspaceOfAgent: (agentId) =>
			agentId === "30000000-0000-4000-8000-000000000001" ? W1 : undefined,
		sendToAgent: (agentId, text) => {
			sent.push(`${agentId}:${text}`);
		},
		openInEditor: (workspaceId, path, at, reveal, split) => {
			opens.push([workspaceId, path, at, reveal, ...(split ? [split] : [])]);
			return Promise.resolve();
		},
		workspaces: () => [info, { ...info, id: W2, folder: "/elsewhere" }],
		places: () => Promise.resolve({ info, machine, toolchain }),
		theme: () => undefined,
		font: () => ({ family: '"SF Mono", monospace', size: 13 }),
		extension: () => sample(["workspaces"]),
		notify: (_r, _n, kind, text) => said.push(`${kind}:${text}`),
		questions: questionsFor(() => Promise.resolve(rowPicked(1))).questions,
		commands: { actOf: () => anAct(false) },
		writeClipboard: (t) => {
			said.push(`clip:${t}`);
			return Promise.resolve();
		},
		readClipboard: () => Promise.resolve("pasted"),
		openExternal: (url) => {
			opened.push(url);
			return Promise.resolve();
		},
		openDevhubLink: (url) => {
			followed.push(url);
			return Promise.resolve();
		},
		pickElement: (workspaceId, title) => {
			picks.push([workspaceId, title]);
			return Promise.resolve(
				workspaceId === "f0000000-0000-4000-8000-000000000001"
					? PICKED
					: undefined,
			);
		},
		runTerminal: (w, argv, o) => {
			terminals.push([w, argv, o]);
			return Promise.resolve();
		},
		runPane: (words) =>
			words[0] === "list"
				? Promise.resolve({
						message: "alpha: 1 tab(s)",
						data: { panes: [{ id: "rpane0001", focused: true }] },
					})
				: words[0] === "zoom"
					? Promise.resolve({ message: "zoomed", data: undefined })
					: Promise.reject(new Error(`there is no pane ${words[1] ?? ""}`)),
		attachContainer: async (w, ref, agreed) => {
			if (!(await agreed("app?"))) return false;
			attached.push([w, ref]);
			return true;
		},
		showPage: (w, repository) => {
			if (w === "f0000000-0000-4000-8000-000000000002")
				return Promise.reject(
					new Error("Sample is not available in this Workspace"),
				);
			shown.push([w, repository]);
			return Promise.resolve();
		},
		...over,
	};
	const call = (
		member: string,
		args: JsonValue[],
		role: "ui" | "machine" | "toolchain" = "machine",
		workspaceId: WorkspaceId | null = W1,
		place: PartPlace | undefined = { kind: "local" },
	) =>
		new ExtensionServices(ports).call(
			{
				repository: anExtension("me/sample"),
				role,
				workspaceId,
				reach: workspaceId === null ? [] : [workspaceId],
				member,
				args: args,
			},
			place,
		);
	return {
		ports,
		call,
		attached,
		kept,
		sent,
		opens,
		said,
		opened,
		followed,
		picks,
		terminals,
		shown,
	};
}

describe("the Workspace a part may name", () => {
	/** Every member main is asked for that names a Workspace: those the broker begins too. */
	const named = Object.entries<ApiMember>(API_MEMBERS)
		.filter(([, one]) => one.takes[0] === "workspace")
		.map(([member]) => member);
	const permission = { code: RPC_ERRORS.permission };
	const without = { extension: () => sample(["layout"]) };
	const nothingDone = (one: ReturnType<typeof make>) =>
		expect([
			one.attached,
			one.opens,
			one.said,
			one.shown,
			one.terminals,
			one.picks,
			one.sent,
		]).toEqual([[], [], [], [], [], [], []]);

	it("is another's only with `workspaces`, whatever the member, asked before any runs", async () => {
		const one = make(without);
		expect(named).toContain("workspace.attachContainer");
		for (const member of named) {
			await expect(
				one.call(member, ["f0000000-0000-4000-8000-000000000002", "k"]),
				member,
			).rejects.toMatchObject({
				...permission,
				message: `${member} in f0000000-0000-4000-8000-000000000002 needs "workspaces", which the machine part of sample does not declare`,
			});
			// A ui part is no Workspace's: the one it was last asked from too.
			await expect(
				one.call(
					member,
					["f0000000-0000-4000-8000-000000000001", "k"],
					"ui",
					W1,
				),
				member,
			).rejects.toMatchObject(permission);
			await expect(one.call(member, [3]), member).rejects.toThrow(
				/the Workspace's id must be text/u,
			);
		}
		nothingDone(one);
	});

	it("is its own without it, an extension no longer enabled included", async () => {
		const { call, opens } = make({ extension: () => undefined });
		await call("workspace.editor.open", [
			"f0000000-0000-4000-8000-000000000001",
			"/a",
		]);
		expect(opens).toHaveLength(1);
		await call("workspace.storage.set", [
			"f0000000-0000-4000-8000-000000000001",
			"own",
			1,
		]);
		await expect(
			call("workspace.storage.get", [
				"f0000000-0000-4000-8000-000000000002",
				"own",
			]),
		).rejects.toThrow(
			/workspace.storage.get was not done in f0000000-0000-4000-8000-000000000002: me\/sample is not installed and enabled any more/u,
		);
	});

	it("is another's for a part away from this Mac only by its host's line, which the refusal gives", async () => {
		const away: PartPlace = { kind: "remote", hostKey: "build-box" };
		const read = (one: ReturnType<typeof make>, place?: PartPlace) =>
			one.call(
				"workspace.settings.get",
				["f0000000-0000-4000-8000-000000000002", null],
				"machine",
				W1,
				place,
			);
		await expect(read(make(), away)).rejects.toMatchObject({
			...permission,
			data: {
				capability: "workspaces",
				hostsLine: '"build-box" = ["workspaces"]',
			},
		});
		const granted = sample(["workspaces"], [["build-box", ["workspaces"]]]);
		await expect(read(make({ extension: () => granted }), away)).resolves.toBe(
			"f0000000-0000-4000-8000-000000000002:all",
		);
	});

	it("is not another's for a part main has no host of", async () => {
		const { ports, said } = make();
		await expect(
			new ExtensionServices(ports).call(
				{
					repository: anExtension("me/sample"),
					role: "machine",
					workspaceId: W1,
					reach: [W1],
					member: "workspace.settings.set",
					args: ["f0000000-0000-4000-8000-000000000002", "k", 1],
				},
				undefined,
			),
		).rejects.toThrow(/the machine part of me\/sample has no host running/u);
		expect(said).toEqual([]);
	});

	it("is read in a pane line's words too, and the window's questions are every Workspace's", async () => {
		const { call } = make(without);
		await call("layout.pane", [["list"]]);
		await call("layout.pane", [
			["list", "--workspace", "f0000000-0000-4000-8000-000000000001"],
		]);
		for (const words of [
			["list", "--workspace", "f0000000-0000-4000-8000-000000000002"],
			["asks"],
		])
			await expect(call("layout.pane", [words])).rejects.toMatchObject(
				permission,
			);
		await expect(
			call(
				"layout.pane",
				[["list", "--workspace", "f0000000-0000-4000-8000-000000000002"]],
				"ui",
				null,
			),
		).rejects.toMatchObject(permission);
	});

	it("is where its page is open when it reveals the page, without `workspaces`", async () => {
		const { call, shown } = make(without);
		await call(
			"page.reveal",
			["f0000000-0000-4000-8000-000000000001"],
			"ui",
			W1,
		);
		expect(shown).toEqual([
			["f0000000-0000-4000-8000-000000000001", "me/sample"],
		]);
		await expect(
			call("page.reveal", ["f0000000-0000-4000-8000-000000000002"], "ui", W1),
		).rejects.toThrow(/not a Workspace this part serves/u);
		expect(shown).toHaveLength(1);
	});
});

describe("main's services", () => {
	it("shows the caller's own page in a Workspace, and passes a refusal on (pages.show)", async () => {
		const { call, shown } = make();
		await call(
			"pages.show",
			["f0000000-0000-4000-8000-000000000001"],
			"ui",
			null,
		);
		expect(shown).toEqual([
			["f0000000-0000-4000-8000-000000000001", "me/sample"],
		]);
		await expect(
			call("pages.show", ["f0000000-0000-4000-8000-000000000002"], "ui", null),
		).rejects.toThrow(/not available in this Workspace/u);
		await expect(call("pages.show", [3], "ui", null)).rejects.toThrow(/text/u);
	});

	it("opens only http and https URLs", async () => {
		const { call, opened } = make();
		await call("browser.open", ["https://example.com/a"]);
		expect(opened).toEqual(["https://example.com/a"]);
		await expect(call("browser.open", ["file:///etc/passwd"])).rejects.toThrow(
			/http and https/u,
		);
		await expect(call("browser.open", ["nope"])).rejects.toThrow(/not a URL/u);
		expect(opened).toHaveLength(1);
	});

	it("has the person pick an element in a Workspace the caller serves, for the extension by its name, and answers null when they picked none", async () => {
		const { call, picks } = make();
		await expect(
			call("browser.pickElement", ["f0000000-0000-4000-8000-000000000001"]),
		).resolves.toEqual(PICKED);
		expect(picks).toEqual([["f0000000-0000-4000-8000-000000000001", "Sample"]]);
		const other = make();
		await expect(
			other.call(
				"browser.pickElement",
				["f0000000-0000-4000-8000-000000000002"],
				"ui",
				W2,
			),
		).resolves.toBeNull();
		await expect(
			call("browser.pickElement", ["f0000000-0000-4000-8000-000000000002"]),
		).rejects.toThrow(
			/f0000000-0000-4000-8000-000000000002 is not a Workspace this part serves, so browser.pickElement cannot reach it/u,
		);
		await expect(call("browser.pickElement", [3])).rejects.toThrow(
			/must be text/u,
		);
		expect(picks).toEqual([["f0000000-0000-4000-8000-000000000001", "Sample"]]);
	});

	it("follows devhub: links alone, refusing another scheme, a long one and one that is not a link, with the reason", async () => {
		const { call, followed, opened } = make();
		await call("links.open", ["devhub:agent/3f2a9c1e"], "ui", null);
		await call("links.open", [" devhub://workspace/login-fix/ "]);
		expect(followed).toEqual([
			"devhub:agent/3f2a9c1e",
			"devhub://workspace/login-fix/",
		]);
		await expect(call("links.open", ["https://example.com/a"])).rejects.toThrow(
			/takes devhub: links, not "https:\/\/example.com\/a"/u,
		);
		await expect(call("links.open", ["javascript:alert(1)"])).rejects.toThrow(
			/takes devhub: links/u,
		);
		await expect(
			call("links.open", [`devhub:file/${"a".repeat(MAX_LINK_LENGTH)}`]),
		).rejects.toThrow(/at most 8192 characters/u);
		await expect(call("links.open", ["devhub:nowhere/1"])).rejects.toThrow(
			/は devhub: リンクとして読めません: devhub:nowhere という種類の devhub: リンクはありません/u,
		);
		await expect(call("links.open", [3])).rejects.toThrow(/must be text/u);
		expect(followed).toHaveLength(2);
		expect(opened).toEqual([]);
	});

	it("answers the theme with its kind, roles and the Editor's font", async () => {
		const base = new ThemeCatalog().find("DevHub Dark");
		if (base === undefined) throw new Error("no DevHub Dark");
		const published = publishedThemeOf(base, false);
		const { call } = make({ theme: () => published });
		const answer = (await call("ui.theme", [], "ui")) as {
			kind: string;
			roles: Record<string, string>;
			font: unknown;
		};
		expect(answer.kind).toBe("dark");
		expect(Object.keys(answer.roles).sort()).toEqual([
			"accent",
			"added",
			"changed",
			"error",
			"hint",
			"info",
			"removed",
			"warning",
		]);
		expect(answer.font).toEqual({ family: '"SF Mono", monospace', size: 13 });
		await expect(make().call("ui.theme", [], "ui")).rejects.toThrow(
			/no theme yet/u,
		);
	});

	it("answers ask, pick and input with the chosen id, value or text", async () => {
		const { call } = make();
		await expect(
			call("ui.ask", [
				"Stop?",
				[
					{ id: "no", label: "No" },
					{ id: "yes", label: "Yes" },
				],
			]),
		).resolves.toBe("yes");
		await expect(
			call("ui.pick", [
				[
					{ label: "a", value: 1 },
					{ label: "b", value: { x: 2 } },
				],
			]),
		).resolves.toEqual({ x: 2 });
		const dismissed = make({
			questions: questionsFor(() => Promise.resolve(CANCELLED)).questions,
		});
		await expect(dismissed.call("ui.input", ["Name"])).resolves.toBeNull();
		const typed = make({
			questions: questionsFor(() => Promise.resolve(lineTyped("bob")))
				.questions,
		});
		await expect(typed.call("ui.input", ["Name", "x"])).resolves.toBe("bob");
	});

	it("lists Workspaces, leaving out ones a toolchain part cannot name", async () => {
		const { call } = make();
		const list = (await call("workspaces.list", [], "toolchain")) as {
			id: string;
		}[];
		expect(list.map((one) => one.id)).toEqual([
			"f0000000-0000-4000-8000-000000000001",
		]);
		await expect(
			call("workspaces.get", ["f0000000-0000-4000-8000-000000000009"]),
		).rejects.toThrow(/not an open/u);
	});

	it("runs a terminal where the broker says", async () => {
		const { call, terminals } = make();
		await call("workspace.terminal.run", [
			"f0000000-0000-4000-8000-000000000001",
			["make"],
			{ in: "toolchain", title: "build" },
		]);
		expect(terminals).toEqual([
			[
				"f0000000-0000-4000-8000-000000000001",
				["make"],
				{ in: "toolchain", title: "build" },
			],
		]);
	});

	it("runs a pane command as its words: what it said and its data, a refusal as the rejection", async () => {
		const { call } = make();
		expect(await call("layout.pane", [["list"]])).toEqual({
			message: "alpha: 1 tab(s)",
			data: { panes: [{ id: "rpane0001", focused: true }] },
		});
		expect(await call("layout.pane", [["zoom", "rpane0001"]])).toEqual({
			message: "zoomed",
			data: null,
		});
		await expect(call("layout.pane", [["focus", "rnone0001"]])).rejects.toThrow(
			/there is no pane rnone0001/u,
		);
	});

	it("attaches a container by name, Compose service or dev container, and refuses the rest", async () => {
		const { questions, drawn } = questionsFor(() =>
			Promise.resolve(rowPicked(0)),
		);
		const { call, attached } = make({ questions });
		await call("workspace.attachContainer", [
			"f0000000-0000-4000-8000-000000000001",
			{ by: "name", name: "web" },
		]);
		await call("workspace.attachContainer", [
			"f0000000-0000-4000-8000-000000000001",
			{ by: "compose", project: "app", service: "db" },
		]);
		expect(attached).toEqual([
			["f0000000-0000-4000-8000-000000000001", { by: "name", name: "web" }],
			[
				"f0000000-0000-4000-8000-000000000001",
				{ by: "compose", project: "app", service: "db" },
			],
		]);
		await expect(
			call("workspace.attachContainer", [
				"f0000000-0000-4000-8000-000000000001",
				{ by: "image" },
			]),
		).rejects.toThrow(/named by/u);
		expect(drawn[0]?.title).toContain("Sample");
		expect(drawn[0]?.question).toContain("app?");
	});

	it("attaches nothing the person does not agree to, and says so", async () => {
		const { questions } = questionsFor(() => Promise.resolve(rowPicked(1)));
		const { call, attached } = make({ questions });
		await expect(
			call("workspace.attachContainer", [
				"f0000000-0000-4000-8000-000000000001",
				{ by: "name", name: "web" },
			]),
		).rejects.toThrow(/The person did not agree/u);
		expect(attached).toEqual([]);
	});

	it("reads and writes a Workspace's settings through main's store", async () => {
		const { call, said } = make();
		await expect(
			call("workspace.settings.get", [
				"f0000000-0000-4000-8000-000000000001",
				"python.analysis",
			]),
		).resolves.toBe("f0000000-0000-4000-8000-000000000001:python.analysis");
		await expect(
			call("workspace.settings.get", [
				"f0000000-0000-4000-8000-000000000001",
				null,
			]),
		).resolves.toBe("f0000000-0000-4000-8000-000000000001:all");
		await call("workspace.settings.set", [
			"f0000000-0000-4000-8000-000000000001",
			"ruff.path",
			["/x"],
		]);
		await call("workspace.settings.set", [
			"f0000000-0000-4000-8000-000000000001",
			"ruff.path",
		]);
		await call("workspace.settings.set", [
			"f0000000-0000-4000-8000-000000000001",
			"ruff.path",
			null,
		]);
		expect(said.filter((one) => one.startsWith("set:"))).toEqual([
			'set:f0000000-0000-4000-8000-000000000001:ruff.path:["/x"]',
			"set:f0000000-0000-4000-8000-000000000001:ruff.path:removed",
			"set:f0000000-0000-4000-8000-000000000001:ruff.path:null",
		]);
		await expect(
			call("workspace.settings.set", [
				"f0000000-0000-4000-8000-000000000001",
				3,
				1,
			]),
		).rejects.toThrow(/the setting's name must be text/u);
	});

	it("keeps storage per extension and, per Workspace, by folder on its machine", async () => {
		const { call } = make();
		await call("storage.set", ["k", { a: 1 }]);
		await call("workspace.storage.set", [
			"f0000000-0000-4000-8000-000000000001",
			"k",
			"here",
		]);
		await call("workspace.storage.set", [
			"f0000000-0000-4000-8000-000000000002",
			"k",
			"there",
		]);
		await expect(call("storage.get", ["k"])).resolves.toEqual({ a: 1 });
		await expect(
			call("workspace.storage.get", [
				"f0000000-0000-4000-8000-000000000001",
				"k",
			]),
		).resolves.toBe("here");
		await expect(
			call("workspace.storage.get", [
				"f0000000-0000-4000-8000-000000000002",
				"k",
			]),
		).resolves.toBe("there");
		// A new instance reads the file again; another extension has none of it.
		const again = make();
		await expect(
			again.call("workspace.storage.get", [
				"f0000000-0000-4000-8000-000000000001",
				"k",
			]),
		).resolves.toBe("here");
		await expect(
			new ExtensionServices({ ...make().ports }).call(
				{
					repository: anExtension("me/other"),
					role: "machine",
					workspaceId: W1,
					reach: [W1],
					member: "storage.get",
					args: ["k"],
				},
				{ kind: "local" },
			),
		).resolves.toBeNull();
		await call("storage.set", ["k", null]);
		expect(readFileSync(join(directory, "me__sample.json"), "utf8")).toContain(
			'"here"',
		);
		await expect(call("storage.set", [" ", "x"])).resolves.toBeNull();
		await expect(call("storage.get", [3])).rejects.toThrow(/non-empty string/u);
	});

	it("reads and writes the secret store by the reference the broker gave", async () => {
		const { call, kept } = make();
		const TOKEN = "devhub://local/docker-hub-token";
		await call("secrets.set", [TOKEN, "s3cret"]);
		expect(kept.get(TOKEN)).toBe("s3cret");
		await expect(call("secrets.get", [TOKEN])).resolves.toBe("s3cret");
		await expect(
			call("secrets.get", ["devhub://local/nothing"]),
		).resolves.toBeNull();
		await expect(call("secrets.get", ["../etc"])).rejects.toThrow(
			/シークレットの参照ではありません/u,
		);
		await expect(
			call("secrets.get", ["op://Private/Docker/token"]),
		).rejects.toThrow(/1Password/u);
		await expect(
			call("secrets.set", ["op://Private/Docker/token", "x"]),
		).rejects.toThrow(/DevHub does not write/u);
	});

	it("finds the Agent beside and queues text only for an Agent of a Workspace it serves", async () => {
		const { call, sent } = make();
		await expect(
			call("agents.beside", ["f0000000-0000-4000-8000-000000000001"]),
		).resolves.toEqual({
			id: "30000000-0000-4000-8000-000000000001",
			name: "Claude",
		});
		await expect(
			call("agents.beside", ["f0000000-0000-4000-8000-000000000002"]),
		).rejects.toThrow(/not a Workspace this part serves/u);
		await expect(
			call("agents.list", ["f0000000-0000-4000-8000-000000000001"]),
		).resolves.toEqual([
			{ id: "30000000-0000-4000-8000-000000000001", name: "Claude" },
			{ id: "30000000-0000-4000-8000-000000000002", name: "Codex" },
		]);
		await expect(
			call("agents.list", ["f0000000-0000-4000-8000-000000000002"]),
		).rejects.toThrow(/not a Workspace this part serves/u);
		await call("agents.send", [
			"30000000-0000-4000-8000-000000000001",
			"please look",
		]);
		expect(sent).toEqual(["30000000-0000-4000-8000-000000000001:please look"]);
		await expect(
			call("agents.send", ["30000000-0000-4000-8000-000000000009", "x"]),
		).rejects.toThrow(/not an Agent of a Workspace/u);
		await expect(
			call(
				"agents.send",
				["30000000-0000-4000-8000-000000000001", "x"],
				"ui",
				null,
			),
		).rejects.toThrow(/not an Agent of a Workspace/u);
		expect(sent).toHaveLength(1);
	});

	it("opens in the Editor at a position, and in a split", async () => {
		const { call, opens } = make();
		await call("workspace.editor.open", [
			"f0000000-0000-4000-8000-000000000001",
			"/Users/me/app/a.rs",
			{ at: { lineNumber: 4, column: 2 }, reveal: true },
		]);
		expect(opens).toEqual([
			[
				"f0000000-0000-4000-8000-000000000001",
				"/Users/me/app/a.rs",
				{ line: 4, column: 2 },
				true,
			],
		]);
		await call("workspace.editor.open", [
			"f0000000-0000-4000-8000-000000000001",
			"/a",
			{ split: "vertical" },
		]);
		expect(opens[1]).toEqual([
			"f0000000-0000-4000-8000-000000000001",
			"/a",
			undefined,
			false,
			"vertical",
		]);
		await expect(
			call("workspace.editor.open", [
				"f0000000-0000-4000-8000-000000000001",
				"/a",
				{ split: "diagonal" },
			]),
		).rejects.toThrow(/split must be/u);
	});

	it("reads a file with no buffer from the machine's disk where it really is, a toolchain's by its machine path", async () => {
		const { call } = make();
		const read = async (file: string, role?: "toolchain") =>
			await call(
				"workspace.editor.read",
				["f0000000-0000-4000-8000-000000000001", file],
				role,
			);
		expect(await read("/workspace/a.rs", "toolchain")).toEqual({
			text: "on disk: /Users/me/app/a.rs",
			finalLineEnd: false,
		});
		expect(await read("/Users/me/app/linked.rs")).toEqual({
			text: "on disk: /Users/me/app/src/real.rs",
			finalLineEnd: false,
		});
		await expect(read("/etc/passwd")).rejects.toThrow(
			"/etc/passwd is not in the Workspace's folder /Users/me/app",
		);
		await expect(read("/workspace/out.txt", "toolchain")).rejects.toThrow(
			"/workspace/out.txt is not under a mount of the toolchain",
		);
	});

	it("refuses a file it does not read whole, with why, by the name it was given", async () => {
		const { call } = make();
		const read = (name: string) =>
			call(
				"workspace.editor.read",
				["f0000000-0000-4000-8000-000000000001", `/workspace/${name}`],
				"toolchain",
			);
		await expect(read("huge.log")).rejects.toThrow(
			/\/workspace\/huge\.log.*256 MB/u,
		);
		await expect(read("none.rs")).rejects.toThrow(
			"/workspace/none.rs is not there",
		);
		await expect(read("image.png")).rejects.toThrow(/バイナリ/u);
	});

	const names = async (
		made: ReturnType<typeof make>,
		role: "ui" | "machine" | "toolchain",
		to: "machine" | "place",
		...files: string[]
	) =>
		(await new ExtensionServices(made.ports).files(W1, role, files, to)).map(
			(one) => (one.kind === "within" ? one.file : null),
		);

	it.each(["machine", "place"] as const)(
		"reaches the Workspace's folder alone, by where a file really is (to: %s)",
		async (to) => {
			for (const role of ["ui", "machine"] as const)
				expect(
					await names(
						make(),
						role,
						to,
						"/Users/me/app/a.rs",
						// A link that stays, and one that leads out.
						"/Users/me/app/linked.rs",
						"/Users/me/app/out.txt",
						"/Users/me/app/../.netrc",
						"/Users/me/application/a.rs",
						"/etc/passwd",
						// A link out to nothing that is there yet.
						"/Users/me/app/gone",
						// The disk's case is the file's.
						"/USERS/me/app/a.rs",
						"/Users/me/app/new/file.rs",
						// A link in from elsewhere, and a `..` after it: the text's.
						"/alias/a.rs",
						"/alias/../.netrc",
						"/Users/me/app",
					),
				).toEqual([
					"/Users/me/app/a.rs",
					"/Users/me/app/linked.rs",
					null,
					null,
					null,
					null,
					null,
					"/USERS/me/app/a.rs",
					"/Users/me/app/new/file.rs",
					"/alias/a.rs",
					null,
					"/Users/me/app",
				]);
		},
	);

	it("reaches a container's mounts for its toolchain part, and no link out of them", async () => {
		const made = make();
		expect(
			await names(
				made,
				"toolchain",
				"machine",
				"/workspace/b.rs",
				"/shared/x.rs",
				"/workspace/out.txt",
				"/etc/passwd",
			),
		).toEqual(["/Users/me/app/b.rs", "/Users/me/shared/x.rs", null, null]);
		expect(
			await names(
				made,
				"toolchain",
				"place",
				"/Users/me/app/a.rs",
				"/Users/me/shared/x.rs",
				"/Users/me/app/out.txt",
				"/etc/x",
			),
		).toEqual(["/workspace/a.rs", "/shared/x.rs", null, null]);
	});

	it("reaches the folder alone for a toolchain part without a container, whose toolchain is the machine", async () => {
		expect(
			await names(
				make({}, null),
				"toolchain",
				"machine",
				"/Users/me/app/a.rs",
				"/etc/passwd",
			),
		).toEqual(["/Users/me/app/a.rs", null]);
	});

	it("says why a file is beyond a part, and what the person can do", async () => {
		const services = new ExtensionServices(make().ports);
		const [machine] = await services.files(
			W1,
			"machine",
			["/etc/x"],
			"machine",
		);
		expect(machine).toEqual({
			kind: "beyond",
			why: expect.stringMatching(
				/^\/etc\/x is not in the Workspace's folder \/Users\/me\/app.*opens the folder the file is in as a Workspace$/u,
			) as string,
		});
		const [toolchain] = await services.files(
			W1,
			"toolchain",
			["/etc/x"],
			"machine",
		);
		expect(toolchain).toEqual({
			kind: "beyond",
			why: expect.stringMatching(/its container mounts/u) as string,
		});
	});
});
