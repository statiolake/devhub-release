import { anNpxPackage } from "../../model/mcpIdentity.testKit.js";
import { anAgentId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import {
	type MachineId,
	THIS_MACHINE,
	machineOfHost,
} from "../../model/machineId.js";
import { readsTexts } from "../runtime/textFile.testKit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrustItem } from "../../model/trust.js";
import { CancellationToken } from "../terminal/ports.js";
import { Declined, Refusal } from "../../model/refusal.js";
import type { Runtime } from "../runtime/runtime.js";
import type { FolderIdentity } from "./folderIdentity.js";
import {
	type TrustStart,
	FolderTrust,
	parentChoices,
	type TrustAnswer,
	type TrustOutcome,
	type TrustRequest,
	trustUnitOf,
} from "./folderTrust.js";
import type { OwnFoldersIn } from "./ownFolders.js";
import { isWithin } from "../../model/pathWithin.js";
import type { LookAtProject } from "./projectFiles.js";
import type { McpProbe } from "./mcpIdentity.js";
import { sha256Hex } from "../../model/sha256.js";
import { aMachine } from "../runtime/runtime.testKit.js";
import { ASKER, aTrustStart } from "./folderTrust.testKit.js";
import { loneFolder } from "../../model/trust.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const MCP = JSON.stringify({
	mcpServers: {
		docs: { command: "npx", args: ["-y", "@acme/docs"] },
		web: { url: "https://example.com/mcp", headers: { Authorization: "x" } },
	},
});

/**
 * `links`: a symlinked folder to where it really is. Folders are every prefix
 * of a file, and every link.
 */
function machineWith(
	files: Map<string, string>,
	links: Map<string, string> = new Map(),
	id: MachineId = THIS_MACHINE,
): Runtime {
	const real = (path: string): string => {
		for (const [link, target] of links) {
			if (path === link || path.startsWith(`${link}/`))
				return real(target + path.slice(link.length));
		}
		return path;
	};
	const machine = aMachine({
		id,
		names: {},
		home: () => Promise.resolve("/home/me"),
		stat: (path: string) => {
			const at = real(path);
			if (files.has(at)) return Promise.resolve("file");
			if (
				[...files.keys()].some((file) => file.startsWith(`${at}/`)) ||
				[...links.values()].includes(at) ||
				at.startsWith("/work") ||
				at.startsWith("/elsewhere")
			)
				return Promise.resolve("directory");
			return Promise.resolve("absent");
		},
		readFile: readsTexts((path) => files.get(real(path))),
		realpath: (path: string) => Promise.resolve(real(path)),
	});
	filesOf.set(machine, files);
	return machine;
}

const filesOf = new WeakMap<object, ReadonlyMap<string, string>>();

/**
 * Every file that is a CLI's in the folder or one above it, however far up: how
 * far each is looked for is `codeAbove.test.ts`'s.
 */
const look: LookAtProject = (runtime, { cli, folder }) => {
	const place = {
		claude: /^(.*)\/(\.mcp\.json)$/u,
		cursor: /^(.*)\/(\.cursor\/mcp\.json)$/u,
		codex: /^(.*)\/(\.codex\/config\.toml)$/u,
		opencode:
			/^(.*?)\/((?:\.opencode\/)?opencode\.jsonc?|\.opencode\/(?:plugin|command))(?:\/.*)?$/u,
		acp: /^$(.)(.)/u,
	}[cli];
	const files = [...filesOf.get(runtime)!].flatMap(([file, text]) => {
		const found = place.exec(file);
		return found !== null && `${folder}/`.startsWith(`${found[1]!}/`)
			? [{ folder: found[1]!, place: found[2]!, file, text }]
			: [];
	});
	return Promise.resolve({ files, home: undefined });
};

/** Changeable mid-test. */
interface World {
	npm: Map<string, { version: string; digest: string }>;
	files: Map<string, string>;
}

function probeOf(world: World): McpProbe {
	return {
		realFile: (path) =>
			Promise.resolve(world.files.has(path) ? path : undefined),
		sha256: (path) => Promise.resolve(sha256Hex(world.files.get(path) ?? "")),
		which: (command) =>
			Promise.resolve(
				world.files.has(`/usr/bin/${command}`)
					? `/usr/bin/${command}`
					: undefined,
			),
		home: () => Promise.resolve("/home/me"),
		readText: () => Promise.resolve(undefined),
		npm: (spec) => {
			const found = world.npm.get(spec);
			return found === undefined
				? Promise.reject(new Error(`npm view ${spec} failed: E404`))
				: Promise.resolve(found);
		},
		pypi: () => Promise.reject(new Error("offline")),
		dockerImage: () => Promise.resolve(undefined),
	};
}

/**
 * The repositories of these tests, as git would describe them:
 * `/work/app` (main worktree, with `sub` committed and `scratch` not),
 * `/work/app-wt` (a linked worktree of it), and everything else in none.
 */
function identify(_runtime: Runtime, root: string): Promise<FolderIdentity> {
	const repository = (
		toplevel: string,
		gitDir: string,
		top: boolean,
		tracked: boolean,
	): FolderIdentity => ({
		kind: "repository",
		commonDir: "/work/app/.git",
		gitDir,
		toplevel,
		top,
		tracked,
	});
	if (root === "/work/app")
		return Promise.resolve(repository(root, "/work/app/.git", true, true));
	if (root === "/work/app/sub")
		return Promise.resolve(
			repository("/work/app", "/work/app/.git", false, true),
		);
	if (root === "/work/app/scratch")
		return Promise.resolve(
			repository("/work/app", "/work/app/.git", false, false),
		);
	if (root === "/work/app-wt")
		return Promise.resolve(
			repository(root, "/work/app/.git/worktrees/app-wt", true, true),
		);
	return Promise.resolve({ kind: "none", reason: "not-a-repository" });
}

/** No test here asks where a program is (`programsCovered.test.ts` does). */
function unasked(): Promise<never> {
	return Promise.reject(new Error("no work tree is asked in these tests"));
}

const CLAUDE = aTrustStart();
const CURSOR = aTrustStart({ cli: "cursor", partial: false });

describe("trustUnitOf", () => {
	it("is the repository, by its common git dir, for its tops and committed subfolders", async () => {
		for (const root of ["/work/app", "/work/app/sub", "/work/app-wt"]) {
			expect(
				trustUnitOf(THIS_MACHINE, root, await identify({} as Runtime, root)),
			).toEqual({
				kind: "repository",
				machine: THIS_MACHINE,
				commonDir: "/work/app/.git",
				worktree: "/work/app",
			});
		}
	});

	it("is the folder itself outside a repository, where HEAD does not have it, and without git", async () => {
		expect(
			trustUnitOf(
				THIS_MACHINE,
				"/work/app/scratch",
				await identify({} as Runtime, "/work/app/scratch"),
			),
		).toEqual({
			kind: "folder",
			machine: THIS_MACHINE,
			path: "/work/app/scratch",
			reason: "untracked",
		});
		expect(
			trustUnitOf(machineOfHost("box"), "/srv/x", {
				kind: "none",
				reason: "git-unavailable",
			}),
		).toEqual({
			kind: "folder",
			machine: machineOfHost("box"),
			path: "/srv/x",
			reason: "git-unavailable",
		});
	});

	it("names a bare repository by its git directory", () => {
		expect(
			trustUnitOf(THIS_MACHINE, "/srv/repo.git", {
				kind: "repository",
				commonDir: "/srv/repo.git",
				gitDir: "/srv/repo.git",
				toplevel: "/srv/repo.git",
				top: true,
				tracked: true,
			}),
		).toMatchObject({ kind: "repository", worktree: "/srv/repo.git" });
	});

	it("offers every folder above as a parent, nearest first, never /", () => {
		expect(parentChoices("/home/me/work/app")).toEqual([
			"/home/me/work",
			"/home/me",
			"/home",
		]);
		expect(parentChoices("/srv")).toEqual([]);
	});
});

/** On this machine. */
const ownFolders: OwnFoldersIn = (_runtime, { folder }) =>
	Promise.resolve(OWN.filter((path) => isWithin(path, folder)));
const OWN = ["/holds/.config/devhub", "/holds/.devhub"];

describe("FolderTrust", () => {
	let directory: string;
	let requests: TrustRequest[];
	let answer: (item: TrustItem) => TrustAnswer;
	let world: World;

	/** Nobody is asked for a work tree. */
	function loadTrust(
		path: Parameters<typeof FolderTrust.load>[0],
		given: Partial<Parameters<typeof FolderTrust.load>[1]> &
			Pick<Parameters<typeof FolderTrust.load>[1], "ask">,
	) {
		return FolderTrust.load(path, {
			identify: identify,
			look: look,
			ownFolders: ownFolders,
			workTree: unasked,
			probe: () => probeOf(world),
			...given,
		});
	}

	const file = () => join(directory, "folder-trust.json");
	const loaded = () =>
		loadTrust(file(), {
			ask: (request) => {
				requests.push(request);
				// An answer that settles nothing is asked again at once, for ever:
				// said here, since no timeout ends it.
				if (requests.length > 20)
					throw new Error("the answer settled nothing: asked again and again");
				return Promise.resolve({
					kind: "answered",
					answers: request.items.map((item) => answer(item)),
				});
			},
			now: () => new Date("2026-11-30T09:00:00.000Z"),
		});
	const load = () => loaded().trust;
	const items = () => requests.flatMap((request) => request.items);
	const servers = () =>
		items().flatMap((item) =>
			item.kind === "mcp-server" ? [item.server.name] : [],
		);

	beforeEach(() => {
		directory = makeTempDir("folder-trust-");
		requests = [];
		answer = () => ({ trusted: true });
		world = {
			npm: new Map([
				["@acme/docs", { version: "1.2.0", digest: "sha512-one" }],
				["@acme/docs@1.2.0", { version: "1.2.0", digest: "sha512-one" }],
			]),
			files: new Map(),
		};
	});

	it("asks about a repository the first time only, and remembers it across a restart", async () => {
		const runtime = machineWith(new Map());
		await load().check(runtime, "/work/app", ASKER, CLAUDE);
		await load().check(runtime, "/work/app", ASKER, CLAUDE);
		expect(requests).toHaveLength(1);
		expect(requests[0]?.items[0]).toMatchObject({
			kind: "unit",
			folder: "/work/app",
			realFolder: "/work/app",
			ancestors: ["/work"],
		});
	});

	describe("a folder above whose files the CLI loads too", () => {
		const OPENCODE = aTrustStart({ cli: "opencode" });
		const PLUGIN = "/work/.opencode/plugin/x.js";
		const LSP = JSON.stringify({
			lsp: { foo: { command: ["foo-lsp", "--stdio"], extensions: [".foo"] } },
		});
		const units = () =>
			items().flatMap((item) =>
				item.kind === "unit" ? [[item.folder, item.because !== undefined]] : [],
			);
		const no = (path: string) => (item: TrustItem) => ({
			trusted: item.kind !== "unit" || item.folder !== path,
		});

		it("is asked about by name with what it would run, once", async () => {
			const runtime = machineWith(new Map([[PLUGIN, "code"]]));
			await load().check(runtime, "/work/app", ASKER, OPENCODE);
			expect(units()).toEqual([
				["/work/app", false],
				["/work", true],
			]);
			expect(JSON.stringify(items()[1])).toContain(PLUGIN);
			await load().check(runtime, "/work/app", ASKER, OPENCODE);
			expect(requests).toHaveLength(1);
		});

		it("is not asked about when it names no code, or a grant covers it", async () => {
			const quiet = machineWith(
				new Map([
					["/work/opencode.json", JSON.stringify({ model: "a/b" })],
					["/work/.opencode/command/hi.md", "Say hi"],
				]),
			);
			const trust = load();
			await trust.check(quiet, "/work/app", ASKER, OPENCODE);
			expect(units()).toEqual([["/work/app", false]]);
			// The repository's own top, for a folder it has.
			const top = machineWith(
				new Map([["/work/app/.opencode/plugin/x.js", "code"]]),
			);
			await trust.check(top, "/work/app/sub", ASKER, OPENCODE);
			expect(units()).toHaveLength(1);
			// Everything under a folder that holds it.
			const code = machineWith(new Map([[PLUGIN, "code"]]));
			await trust.trustParent(code, "/work");
			await trust.check(code, "/work/app", ASKER, OPENCODE);
			expect(units()).toHaveLength(1);
		});

		it("asks about the repository a folder it does not have is in, when its top has code", async () => {
			const runtime = machineWith(
				new Map([["/work/app/.opencode/plugin/x.js", "code"]]),
			);
			await load().check(runtime, "/work/app/scratch", ASKER, OPENCODE);
			expect(units()).toEqual([
				["/work/app/scratch", false],
				["/work/app", true],
			]);
		});

		it("refuses the start when it is not trusted and cannot be left out, saying which file", async () => {
			const runtime = machineWith(
				new Map([
					[PLUGIN, "code"],
					["/work/opencode.json", LSP],
				]),
			);
			answer = no("/work");
			await expect(
				load().check(runtime, "/work/app", ASKER, OPENCODE),
			).rejects.toThrow(PLUGIN);
			// The folder itself was trusted beside it, and stays so.
			answer = () => ({ trusted: true });
			requests = [];
			await load().check(runtime, "/work/app", ASKER, OPENCODE);
			expect(units()).toEqual([["/work", true]]);
		});

		it("starts without its programs when all of them can be turned off, asked once", async () => {
			const runtime = machineWith(new Map([["/work/opencode.json", LSP]]));
			answer = no("/work");
			expect(
				await load().check(runtime, "/work/app", ASKER, OPENCODE),
			).toMatchObject({ programsOff: [{ section: "lsp", name: "foo" }] });
			expect(requests).toHaveLength(1);
			// A CLI that takes no word of it cannot.
			await expect(
				load().check(runtime, "/work/app", ASKER, {
					...OPENCODE,
					partial: false,
				}),
			).rejects.toThrow("/work/opencode.json");
			answer = () => ({ trusted: true });
			expect(
				await load().check(runtime, "/work/app", ASKER, OPENCODE),
			).toMatchObject({ programsOff: [] });
		});
	});

	it("says how a folder stands without asking (a Workspace's settings read it)", async () => {
		const runtime = machineWith(new Map());
		const trust = load();
		expect(await trust.trustOf(runtime, "/work/app")).toMatchObject({
			trusted: false,
		});
		await trust.check(runtime, "/work/app", ASKER, CLAUDE);
		expect(await trust.trustOf(runtime, "/work/app/sub")).toMatchObject({
			trusted: true,
		});
		expect(await trust.trustOf(runtime, "/work/other")).toMatchObject({
			trusted: false,
		});
		expect(requests).toHaveLength(1);
	});

	it("asks for a folder's settings with the folder's row alone, and trusts by it what an Agent's start would", async () => {
		const runtime = machineWith(new Map([["/work/app/.mcp.json", MCP]]));
		const trust = load();
		const changed = vi.fn();
		trust.onChanged(changed);
		const SETTINGS = {
			purpose: "to read its settings",
			reach: { says: "nothing", facts: [] },
		};
		const ask = async () =>
			trust.askFolder(
				await trust.trustOf(runtime, "/work/app/sub"),
				"/work/app/sub",
				{ name: "the Editor", kind: "editor" },
				SETTINGS,
			);
		await ask();
		expect(requests).toMatchObject([
			{
				asker: { name: "the Editor", kind: "editor" },
				items: [
					{
						kind: "unit",
						folder: "/work/app/sub",
						because: [SETTINGS],
					},
				],
			},
		]);
		expect(changed).toHaveBeenCalledTimes(1);
		expect(await trust.trustOf(runtime, "/work/app")).toMatchObject({
			trusted: true,
		});
		// Trusted by now: nothing is asked.
		await ask();
		expect(requests).toHaveLength(1);
	});

	it("covers the repository's committed subfolders and its worktrees, and nothing else", async () => {
		const runtime = machineWith(new Map());
		const trust = load();
		await trust.check(runtime, "/work/app", ASKER, CLAUDE);
		await trust.check(runtime, "/work/app/sub", ASKER, CLAUDE);
		await trust.check(runtime, "/work/app-wt", ASKER, CLAUDE);
		expect(requests).toHaveLength(1);
		await trust.check(runtime, "/work/app/scratch", ASKER, CLAUDE);
		await trust.check(runtime, "/work/other", ASKER, CLAUDE);
		expect(requests).toHaveLength(3);
	});

	it("tells Codex the repository's top only when the start is covered by the repository's trust", async () => {
		const runtime = machineWith(new Map());
		const trust = load();
		const sub = await trust.check(
			runtime,
			"/work/app/sub",
			ASKER,
			aTrustStart({ cli: "codex" }),
		);
		expect(sub.projectRoot).toBe("/work/app");
		const scratch = await trust.check(
			runtime,
			"/work/app/scratch",
			ASKER,
			aTrustStart({ cli: "codex" }),
		);
		expect(scratch.projectRoot).toBe("/work/app/scratch");
	});

	it.each([
		["/work", "/work/app/scratch"],
		["/work/app/scratch", "/work"],
	])(
		"tells Codex the repository's top when any parent grant covers it (%s, then %s)",
		async (first, second) => {
			const trust = load();
			for (const path of [first, second])
				trust.trustUnit({ kind: "parent", machine: THIS_MACHINE, path });
			const { projectRoot } = await trust.check(
				machineWith(new Map()),
				"/work/app/scratch",
				ASKER,
				aTrustStart({ cli: "codex" }),
			);
			expect(projectRoot).toBe("/work/app");
		},
	);

	it("refuses, visibly, when the repository is declined, and asks again next time", async () => {
		answer = () => ({ trusted: false });
		const runtime = machineWith(new Map());
		await expect(
			load().check(runtime, "/work/app", ASKER, CLAUDE),
		).rejects.toThrow(Declined);
		await expect(
			load().check(runtime, "/work/app", ASKER, CLAUDE),
		).rejects.toThrow(/リポジトリ \/work\/app を信頼しなかった/);
		expect(requests).toHaveLength(2);
	});

	it("asks for each Agent that starts in one folder at the same time, having looked at it once", async () => {
		const runtime = machineWith(new Map());
		const looked = vi.fn(identify);
		const asked: TrustRequest[] = [];
		const { trust } = loadTrust(file(), {
			ask: (request) => {
				asked.push(request);
				return new Promise((resolve) => {
					request.gone?.onCancelled(() => {
						resolve({ kind: "unanswered", why: "gone" });
					});
				});
			},
			identify: looked,
			now: () => new Date("2026-11-30T09:00:00.000Z"),
		});
		const [first, second, third] = [1, 2, 3].map(() => new CancellationToken());
		const check = (agentId: AgentId, gone: CancellationToken) =>
			trust.check(
				runtime,
				"/work/app",
				{ kind: "agent", agentId, name: agentId },
				CLAUDE,
				gone,
			);
		const settled = Promise.allSettled([
			check(anAgentId("one"), first!),
			check(anAgentId("two"), second!),
		]);
		await vi.waitFor(() => expect(asked).toHaveLength(2));
		expect(asked.map((one) => one.asker.name)).toEqual(["one", "two"]);
		expect(looked).toHaveBeenCalledTimes(1);
		first!.cancel();
		expect(asked[1]!.gone?.isCancelled).toBe(false);
		second!.cancel();
		expect((await settled).map((one) => one.status)).toEqual([
			"rejected",
			"rejected",
		]);
		const again = check(anAgentId("three"), third!);
		await vi.waitFor(() => expect(asked).toHaveLength(3));
		expect(looked).toHaveBeenCalledTimes(2);
		third!.cancel();
		await expect(again).rejects.toThrow(/エージェントを始めませんでした/);
	});

	it.each([
		["withdrawn", /質問が取り下げられたので、\/work\/app では/],
		["gone", /聞いた側がもう待っていないので、\/work\/app では/],
	] as const)(
		"starts and remembers nothing when nobody answered (%s), and does not call it a no",
		async (why, words) => {
			const { trust } = loadTrust(file(), {
				ask: () => Promise.resolve({ kind: "unanswered", why }),
			});
			const refused: unknown = await trust
				.check(machineWith(new Map()), "/work/app", ASKER, CLAUDE)
				.catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(Refusal);
			expect(refused).not.toBeInstanceOf(Declined);
			expect((refused as Refusal).message).toMatch(words);
			expect((refused as Refusal).message).not.toContain("信頼しなかった");
			expect(trust.grants()).toEqual([]);
		},
	);

	it("takes no answer that is not one for each row", async () => {
		const { trust } = loadTrust(file(), {
			ask: () =>
				Promise.resolve({ kind: "answered", answers: [{ trusted: true }] }),
		});
		await expect(
			trust.check(
				machineWith(new Map([["/work/app/.mcp.json", MCP]])),
				"/work/app",
				ASKER,
				aTrustStart(),
			),
		).rejects.toThrow("answered 1 of 3 items");
		expect(trust.grants()).toEqual([]);
	});

	it("asks again only what was not before the person as they answered, and keeps what they said", async () => {
		const asked: string[][] = [];
		const trust = loadTrust(file(), {
			ask: (request) => {
				asked.push(request.items.map((item) => item.kind));
				return Promise.resolve({
					kind: "answered",
					// The first time the folder's row had not joined yet.
					answers: request.items.map((item, at) =>
						asked.length > 1 || item.kind === "mcp-server"
							? { trusted: asked.length > 1 || at === 1 }
							: undefined,
					),
				});
			},
		}).trust;
		const outcome = await trust.check(
			machineWith(new Map([["/work/app/.mcp.json", MCP]])),
			"/work/app",
			ASKER,
			CLAUDE,
		);
		expect(asked).toEqual([["unit", "mcp-server", "mcp-server"], ["unit"]]);
		expect(trust.grants().map((grant) => grant.kind)).toEqual([
			"unit",
			"mcp-server",
		]);
		expect(outcome.leftOut).toHaveLength(1);
	});

	describe("MCP servers", () => {
		const runtime = () => machineWith(new Map([["/work/app/.mcp.json", MCP]]));

		it("asks one row per server, with its identity, in the same request as the folder", async () => {
			await load().check(runtime(), "/work/app", ASKER, CLAUDE);
			expect(requests).toHaveLength(1);
			expect(items().map((item) => item.kind)).toEqual([
				"unit",
				"mcp-server",
				"mcp-server",
			]);
			const docs = items()[1];
			expect(docs).not.toHaveProperty("was");
			expect(docs).toMatchObject({
				kind: "mcp-server",
				required: false,
				server: {
					name: "docs",
					file: "/work/app/.mcp.json",
					identity: {
						transport: "stdio",
						package: {
							launcher: "npx",
							ecosystem: "npm",
							spec: "@acme/docs",
							name: "@acme/docs",
							pinned: false,
							resolved: {
								kind: "resolved",
								version: "1.2.0",
								digest: "sha512-one",
							},
						},
					},
				},
			});
			// Header values are never kept, only that there is one.
			expect(JSON.stringify(items()[2])).not.toContain('"x"');
		});

		it("asks nothing the second time, and trusts the same server wherever it appears", async () => {
			const trust = load();
			await trust.check(runtime(), "/work/app", ASKER, CLAUDE);
			await trust.check(runtime(), "/work/app", ASKER, CLAUDE);
			expect(requests).toHaveLength(1);
			// The same two servers in another trusted folder: nothing to ask.
			answer = () => ({ trusted: true });
			await trust.check(
				machineWith(new Map([["/work/other/.mcp.json", MCP]])),
				"/work/other",
				ASKER,
				CLAUDE,
			);
			expect(requests[1]?.items.map((item) => item.kind)).toEqual(["unit"]);
		});

		it("leaves an unchecked server out of a CLI that can start without it, and remembers nothing for it", async () => {
			answer = (item) => ({
				trusted: !(item.kind === "mcp-server" && item.server.name === "docs"),
			});
			const outcome: TrustOutcome = await load().check(
				runtime(),
				"/work/app",
				ASKER,
				CLAUDE,
			);
			expect(outcome.leftOut.map((server) => server.name)).toEqual(["docs"]);
			expect(outcome.servers).toHaveLength(2);
			requests = [];
			await load().check(runtime(), "/work/app", ASKER, CLAUDE);
			expect(servers()).toEqual(["docs"]);
		});

		it("refuses the start when the CLI cannot be started on some servers only", async () => {
			const cursor = machineWith(
				new Map([["/work/app/.cursor/mcp.json", MCP]]),
			);
			answer = (item) => ({ trusted: item.kind === "unit" });
			await expect(
				load().check(cursor, "/work/app", ASKER, CURSOR),
			).rejects.toThrow(/MCP サーバー docs（.*）を信頼しなかった/);
			expect(
				items().every((item) => (item.kind === "unit" ? true : item.required)),
			).toBe(true);
		});

		it("never remembers a server trusted without its folder", async () => {
			answer = (item) => ({ trusted: item.kind === "mcp-server" });
			await expect(
				load().check(runtime(), "/work/app", ASKER, CLAUDE),
			).rejects.toThrow(Declined);
			expect(load().grants()).toEqual([]);
		});

		it("asks again when an unpinned package resolves to a new release, saying it changed", async () => {
			const trust = load();
			await trust.check(runtime(), "/work/app", ASKER, CLAUDE);
			world.npm.set("@acme/docs", { version: "1.3.0", digest: "sha512-two" });
			requests = [];
			await trust.check(runtime(), "/work/app", ASKER, CLAUDE);
			expect(items()).toEqual([
				expect.objectContaining({
					kind: "mcp-server",
					was: expect.objectContaining({
						package: expect.objectContaining({
							resolved: expect.objectContaining({ version: "1.2.0" }),
						}),
					}),
					server: expect.objectContaining({
						name: "docs",
						identity: expect.objectContaining({
							package: expect.objectContaining({
								resolved: expect.objectContaining({ version: "1.3.0" }),
							}),
						}),
					}),
				}),
			]);
		});

		it("asks once about a package that cannot be resolved, whatever the failure says each time", async () => {
			world.npm.clear();
			let attempt = 0;
			const probe = probeOf(world);
			const trust = loadTrust(file(), {
				ask: (request) => {
					requests.push(request);
					return Promise.resolve({
						kind: "answered",
						answers: request.items.map(() => ({ trusted: true })),
					});
				},
				probe: () => ({
					...probe,
					npm: () => {
						attempt += 1;
						return Promise.reject(
							new Error(`npm view failed: see log ${String(attempt)}`),
						);
					},
				}),
			}).trust;
			await trust.check(runtime(), "/work/app", ASKER, CLAUDE);
			expect(items()[1]).toMatchObject({
				server: {
					identity: {
						package: {
							resolved: {
								kind: "unresolved",
								reason: "npm view failed: see log 1",
							},
						},
					},
				},
			});
			requests = [];
			await trust.check(runtime(), "/work/app", ASKER, CLAUDE);
			expect(requests).toEqual([]);
		});

		it("keeps a pinned package trusted while its release is the same, and asks when its integrity changes", async () => {
			const pinned = JSON.stringify({
				mcpServers: {
					docs: { command: "npx", args: ["-y", "@acme/docs@1.2.0"] },
				},
			});
			const machine = machineWith(new Map([["/work/app/.mcp.json", pinned]]));
			const trust = load();
			await trust.check(machine, "/work/app", ASKER, CLAUDE);
			expect(items()[1]).toMatchObject({
				server: { identity: { package: { pinned: true } } },
			});
			// A newer release of the unpinned tag changes nothing for the pin.
			world.npm.set("@acme/docs", { version: "9.0.0", digest: "sha512-new" });
			requests = [];
			await trust.check(machine, "/work/app", ASKER, CLAUDE);
			expect(requests).toEqual([]);
			// The same version republished under another integrity is another thing.
			world.npm.set("@acme/docs@1.2.0", {
				version: "1.2.0",
				digest: "sha512-tampered",
			});
			await trust.check(machine, "/work/app", ASKER, CLAUDE);
			expect(servers()).toEqual(["docs"]);
		});

		it("asks again when a local server's binary changes", async () => {
			const local = JSON.stringify({
				mcpServers: { tool: { command: "./bin/tool", args: ["--stdio"] } },
			});
			const machine = machineWith(new Map([["/work/app/.mcp.json", local]]));
			world.files.set("/work/app/bin/tool", "v1");
			const trust = load();
			await trust.check(machine, "/work/app", ASKER, CLAUDE);
			expect(items()[1]).toMatchObject({
				server: {
					identity: {
						binary: {
							kind: "hashed",
							path: "/work/app/bin/tool",
							sha256: sha256Hex("v1"),
						},
					},
				},
			});
			requests = [];
			await trust.check(machine, "/work/app", ASKER, CLAUDE);
			expect(requests).toEqual([]);
			world.files.set("/work/app/bin/tool", "v2");
			await trust.check(machine, "/work/app", ASKER, CLAUDE);
			expect(servers()).toEqual(["tool"]);
		});

		it("keeps secret-looking env values out of the file, as hashes that still change the identity", async () => {
			const secret = "sk-live-0123456789abcdef0123456789";
			const config = (key: string) =>
				JSON.stringify({
					mcpServers: {
						db: {
							command: "/usr/bin/dbmcp",
							env: { API_KEY: key, REGION: "eu" },
						},
					},
				});
			world.files.set("/usr/bin/dbmcp", "bin");
			const files = new Map([["/work/app/.mcp.json", config(secret)]]);
			const trust = load();
			await trust.check(machineWith(files), "/work/app", ASKER, CLAUDE);
			const written = readFileSync(file(), "utf8");
			expect(written).not.toContain(secret);
			expect(written).toContain('"REGION"');
			files.set(
				"/work/app/.mcp.json",
				config("sk-live-another-key-0123456789abcd"),
			);
			requests = [];
			await trust.check(machineWith(files), "/work/app", ASKER, CLAUDE);
			expect(servers()).toEqual(["db"]);
		});

		it("compares a server with what was trusted on its own machine alone", async () => {
			const files = new Map([["/work/app/.mcp.json", MCP]]);
			const trust = load();
			const box = machineWith(files, new Map(), machineOfHost("box"));
			await trust.check(box, "/work/app", ASKER, aTrustStart());
			world.npm.set("@acme/docs", { version: "2.0.0", digest: "sha512-two" });
			requests = [];
			await trust.check(machineWith(files), "/work/app", ASKER, aTrustStart());
			expect(servers()).toEqual(["docs", "web"]);
			for (const item of items()) expect(item).not.toHaveProperty("was");
		});

		it("finds Claude's .mcp.json above the folder, past the repository's top", async () => {
			const machine = machineWith(new Map([["/work/.mcp.json", MCP]]));
			await load().check(machine, "/work/app/sub", ASKER, CLAUDE);
			expect(servers()).toEqual(["docs", "web"]);
			requests = [];
			// Cursor reads another file.
			await load().check(machine, "/work/app/sub", ASKER, CURSOR);
			expect(servers()).toEqual([]);
		});

		it("reads Codex's and opencode's own files and shapes", async () => {
			const machine = machineWith(
				new Map([
					[
						"/work/app/.codex/config.toml",
						'[mcp_servers.git]\ncommand = "uvx"\nargs = ["mcp-server-git==0.6.2"]\n[mcp_servers.off]\ncommand = "x"\nenabled = false\n',
					],
					[
						"/work/app/opencode.jsonc",
						'{\n // comment\n "mcp": { "img": { "type": "local", "command": ["docker", "run", "-i", "--rm", "ghcr.io/acme/mcp@sha256:' +
							"a".repeat(64) +
							'"], }, },\n}',
					],
				]),
			);
			await load().check(
				machine,
				"/work/app/sub",
				ASKER,
				aTrustStart({ cli: "codex" }),
			);
			expect(items()[1]).toMatchObject({
				server: {
					name: "git",
					identity: {
						package: {
							ecosystem: "pypi",
							name: "mcp-server-git",
							pinned: true,
							resolved: { kind: "unresolved", reason: "offline" },
						},
					},
				},
			});
			expect(servers()).toEqual(["git"]);
			requests = [];
			await load().check(
				machine,
				"/work/app",
				ASKER,
				aTrustStart({ cli: "opencode" }),
			);
			expect(items()[0]).toMatchObject({
				server: {
					name: "img",
					identity: {
						package: {
							ecosystem: "docker",
							pinned: true,
							resolved: {
								kind: "resolved",
								digest: `sha256:${"a".repeat(64)}`,
							},
						},
					},
				},
			});
		});

		it("asks about a server named above the folder by where the folder really is", async () => {
			const machine = machineWith(
				new Map([
					[
						"/elsewhere/.opencode/opencode.json",
						'{"mcp":{"above":{"type":"local","command":["uvx","above"]}}}',
					],
					[
						"/work/opencode.json",
						'{"mcp":{"over":{"type":"local","command":["uvx","over"]}}}',
					],
				]),
				new Map([["/work/link", "/elsewhere/in/own"]]),
			);
			const opencode = aTrustStart({ cli: "opencode" });
			await load().check(machine, "/work/link", ASKER, opencode);
			expect(servers()).toEqual(["above"]);
			expect(requests[0]?.items[0]).toMatchObject({
				folder: "/work/link",
				unit: { path: "/elsewhere/in/own" },
			});
			requests = [];
			await load().check(machine, "/work/plain", ASKER, opencode);
			expect(servers()).toEqual(["over"]);
		});

		it("fails the start for a file it cannot show", async () => {
			await expect(
				load().check(
					machineWith(new Map([["/work/app/.mcp.json", "{"]])),
					"/work/app",
					ASKER,
					CLAUDE,
				),
			).rejects.toThrow(/is not valid JSON/);
		});
	});

	describe("a folder that holds DevHub's own", () => {
		const check = (folder: string, start: Partial<TrustStart> = {}) =>
			load().check(machineWith(new Map()), folder, ASKER, {
				...CLAUDE,
				...start,
			});
		const says = () =>
			items().flatMap((item) =>
				item.kind === "unit"
					? (item.because ?? []).map(({ reach }) => reach.says)
					: [],
			);
		const line = `この中には DevHub 自身のフォルダ（${OWN.join("、")}）があり、エージェントは DevHub の設定、与えた許可、記録を書き換えられます。`;

		it("says so once, though it was trusted before without it", async () => {
			load().trustUnit({
				kind: "parent",
				machine: THIS_MACHINE,
				path: "/holds",
			});
			await check("/holds/elsewhere");
			expect(requests).toEqual([]);
			await check("/holds");
			expect(says()).toEqual([line]);
			await check("/holds");
			expect(requests).toHaveLength(1);
		});

		it("keeps what was trusted as it was when the answer is no, and does not start", async () => {
			const unit = loneFolder("/holds");
			load().trustUnit(unit);
			answer = () => ({ trusted: false });
			await expect(check("/holds")).rejects.toThrow(Declined);
			expect(load().grants()).toMatchObject([{ unit }]);
		});

		it("has a CLI that can be told to keep out of them told, and says nothing", async () => {
			expect(
				(await check("/holds", { keepsOut: () => Promise.resolve(true) }))
					.keepOut,
			).toEqual(OWN);
			expect(says()).toEqual([]);
			// One that cannot is asked about still.
			await check("/holds");
			expect(says()).toEqual([line]);
		});

		it("says it of the folder itself: that one is opened to be written in", async () => {
			const own = OWN[0]!;
			expect(
				(await check(own, { keepsOut: () => Promise.resolve(true) })).keepOut,
			).toEqual([]);
			expect(says()).toEqual([
				expect.stringContaining(`フォルダ（${own}）があり`),
			]);
		});
	});

	describe("parent grants", () => {
		const under =
			(parent: string) =>
			(item: TrustItem): TrustAnswer =>
				item.kind === "unit" ? { trusted: true, parent } : { trusted: true };

		it("covers every folder and repository beneath it on that machine, and nothing beside it", async () => {
			answer = under("/work");
			const runtime = machineWith(new Map());
			const trust = load();
			await trust.check(runtime, "/work/app", ASKER, CLAUDE);
			expect(trust.grants()).toEqual([
				expect.objectContaining({
					kind: "unit",
					unit: { kind: "parent", machine: THIS_MACHINE, path: "/work" },
				}),
			]);
			requests = [];
			await trust.check(runtime, "/work/other", ASKER, CLAUDE);
			await trust.check(runtime, "/work/app/scratch", ASKER, CLAUDE);
			expect(requests).toEqual([]);
			// Not a sibling that only starts with the same letters.
			answer = () => ({ trusted: true });
			await trust.check(runtime, "/workshop", ASKER, CLAUDE);
			// Not the same path on another machine.
			await trust.check(
				machineWith(new Map(), new Map(), machineOfHost("box")),
				"/work/other",
				ASKER,
				CLAUDE,
			);
			expect(requests).toHaveLength(2);
		});

		it("matches by real path: a link into it is covered, a link out of it is not", async () => {
			answer = under("/work");
			const runtime = machineWith(
				new Map(),
				new Map([
					["/home/me/app-link", "/work/app"],
					["/work/out", "/elsewhere/thing"],
				]),
			);
			const trust = load();
			await trust.check(runtime, "/work/other", ASKER, CLAUDE);
			requests = [];
			answer = () => ({ trusted: true });
			await trust.check(runtime, "/home/me/app-link", ASKER, CLAUDE);
			expect(requests).toEqual([]);
			await trust.check(runtime, "/work/out", ASKER, CLAUDE);
			expect(items()).toEqual([
				expect.objectContaining({
					kind: "unit",
					folder: "/work/out",
					realFolder: "/elsewhere/thing",
					ancestors: ["/elsewhere"],
				}),
			]);
		});

		it("asks again, granting nothing, when the place picked does not cover the folder", async () => {
			// Picked on the row of an Agent that starts elsewhere in the repository.
			const picks = [
				{ trusted: true, parent: "/elsewhere" },
				{ trusted: true },
			];
			answer = () => picks.shift()!;
			const trust = load();
			await trust.check(machineWith(new Map()), "/work/app", ASKER, CLAUDE);
			expect(requests).toHaveLength(2);
			expect(requests[1]?.items).toMatchObject([
				{ kind: "unit", folder: "/work/app", ancestors: ["/work"] },
			]);
			expect(trust.grants()).toMatchObject([
				{ kind: "unit", unit: { kind: "repository" } },
			]);
		});

		it("takes a place that is the folder itself, picked for an Agent below it", async () => {
			answer = under("/work/app");
			const trust = load();
			await trust.check(machineWith(new Map()), "/work/app", ASKER, CLAUDE);
			expect(requests).toHaveLength(1);
			expect(trust.grants()).toMatchObject([
				{ unit: { kind: "parent", path: "/work/app" } },
			]);
		});

		it("is added from Settings by its real path, and never for /", async () => {
			const runtime = machineWith(
				new Map(),
				new Map([
					["/home/me/w", "/work"],
					["/home/me/all", "/"],
				]),
			);
			const trust = load();
			await trust.trustParent(runtime, "/home/me/w");
			expect(trust.grants()).toEqual([
				expect.objectContaining({
					unit: { kind: "parent", machine: THIS_MACHINE, path: "/work" },
				}),
			]);
			for (const all of ["/", "/home/me/all"])
				await expect(trust.trustParent(runtime, all)).rejects.toThrow(
					/\/ より下のフォルダ/,
				);
			await expect(trust.trustParent(runtime, "work")).rejects.toThrow(
				/not an absolute path/,
			);
			expect(trust.grants()).toHaveLength(1);
			await trust.check(runtime, "/work/app", ASKER, CLAUDE);
			expect(requests).toEqual([]);
		});
	});

	it("lists what it remembers, with when, and forgets what is revoked", async () => {
		const trust = load();
		await trust.check(
			machineWith(new Map([["/work/app/.mcp.json", MCP]])),
			"/work/app",
			ASKER,
			CLAUDE,
		);
		const grants = trust.grants();
		expect(grants.map((grant) => grant.kind)).toEqual([
			"unit",
			"mcp-server",
			"mcp-server",
		]);
		expect(grants[0]?.grantedAt).toBe("2026-11-30T09:00:00.000Z");
		// The file gives back what was trusted, whole.
		expect(load().grants()).toEqual(grants);
		trust.revoke(grants[1]!.id);
		expect(load().grants()).toHaveLength(2);
		expect(() => {
			trust.revoke("nope");
		}).toThrow(/no trust decision/);
	});

	describe("a file of an earlier version", () => {
		const written = () =>
			JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;
		const repository = {
			unit: {
				kind: "repository",
				machine: THIS_MACHINE,
				commonDir: "/work/app/.git",
				worktree: "/work/app",
			},
			grantedAt: "2026-11-01T00:00:00.000Z",
		};
		const approval = {
			machine: THIS_MACHINE,
			folder: "/work/app",
			digest: "0".repeat(64),
			files: [".mcp.json"],
			servers: [],
			grantedAt: "2026-11-01T00:00:00.000Z",
		};
		const grantedBefore = (machine: MachineId, path: string) => ({
			unit: { kind: "folder", machine, path, reason: "granted-before" },
			grantedAt: null,
		});

		it("version 1: drops every grant, one line each naming the folder, and asks again", async () => {
			writeFileSync(
				file(),
				JSON.stringify({
					version: 1,
					folders: {
						"local\0/work/app": { config: "0".repeat(64) },
						"ssh:box\0/srv/x": {},
					},
				}),
			);
			const { trust, dropped, refused } = loaded();
			expect(refused).toBeUndefined();
			expect(dropped).toEqual([
				`${file()}: dropped the trust of the folder /work/app, granted before trust followed repositories (version 1); it is asked about again at its next open.`,
				`${file()}: dropped the approval of the whole MCP and hook configuration of /work/app, made before servers were trusted one by one (version 2); its servers are asked about again at the next Agent start there.`,
				`${file()}: dropped the trust of the folder /srv/x on box, granted before trust followed repositories (version 1); it is asked about again at its next open.`,
			]);
			expect(trust.grants()).toEqual([]);
			expect(written()).toMatchObject({ version: 4, units: [], servers: [] });
			expect(written()).not.toHaveProperty("legacyConfigs");
			expect(loaded().dropped).toEqual([]);
			await trust.check(machineWith(new Map()), "/work/app", ASKER, CLAUDE);
			expect(requests).toHaveLength(1);
		});

		it("version 2: keeps its grants but a version-1 folder's and its configuration approvals, and asks per server", async () => {
			writeFileSync(
				file(),
				JSON.stringify({
					version: 2,
					units: [repository, grantedBefore(THIS_MACHINE, "/work/old")],
					configs: [approval],
				}),
			);
			const { trust, dropped } = loaded();
			expect(dropped).toEqual([
				`${file()}: dropped the trust of the folder /work/old, granted before trust followed repositories (version 1); it is asked about again at its next open.`,
				`${file()}: dropped the approval of the whole MCP and hook configuration of /work/app, made before servers were trusted one by one (version 2); its servers are asked about again at the next Agent start there.`,
			]);
			expect(written()).toMatchObject({ version: 4, units: [repository] });
			await trust.check(
				machineWith(new Map([["/work/app/.mcp.json", MCP]])),
				"/work/app",
				ASKER,
				CLAUDE,
			);
			expect(servers()).toEqual(["docs", "web"]);
			expect(
				load()
					.grants()
					.map((grant) => grant.kind),
			).toEqual(["unit", "mcp-server", "mcp-server"]);
		});

		it("version 3: drops what it still kept from earlier versions and writes itself back without them", () => {
			writeFileSync(
				file(),
				JSON.stringify({
					version: 3,
					salt: "s".repeat(32),
					units: [
						repository,
						{
							...grantedBefore(machineOfHost("box"), "/srv/x"),
							fromVersion1: true,
						},
					],
					servers: [],
					legacyConfigs: [approval],
				}),
			);
			const { trust, dropped } = loaded();
			expect(dropped).toEqual([
				`${file()}: dropped the trust of the folder /srv/x on box, granted before trust followed repositories (version 1); it is asked about again at its next open.`,
				`${file()}: dropped the approval of the whole MCP and hook configuration of /work/app, made before servers were trusted one by one (version 2); its servers are asked about again at the next Agent start there.`,
			]);
			expect(trust.grants().map((grant) => grant.id)).toEqual([
				"repository\0local\0/work/app/.git",
			]);
			expect(written()).toEqual({
				version: 4,
				salt: "s".repeat(32),
				units: [repository],
				servers: [],
			});
		});

		it("version 3: masks a server's values it showed, and asks about none again whose values are the same", async () => {
			const value = ["pa", "55", "wd"].join("x");
			const given = (name: string, by: string) => `\${${name}:-${by}}`;
			const config = (by: string) =>
				JSON.stringify({
					mcpServers: {
						docs: {
							command: "npx",
							args: ["-y", "@acme/docs"],
							env: { API_KEY: given("API_KEY", by), REGION: "eu" },
							note: "as it stands",
						},
						tool: {
							command: "node",
							args: ["./server.js", `--token=${given("TOKEN", by)}`],
							helper: "./helper.sh",
						},
						web: { url: `https://example.com/mcp?key=${given("K", by)}` },
					},
				});
			world.files.set("/usr/bin/node", "node");
			world.files.set("/work/app/server.js", "server");
			world.files.set("/work/app/helper.sh", "helper");
			const hash = (text: string) => sha256Hex(text);
			const server = (name: string, identity: object) => ({
				machine: "local",
				key: name,
				server: { name, file: "/work/app/.mcp.json", identity },
				grantedAt: "2026-11-01T00:00:00.000Z",
			});
			writeFileSync(
				file(),
				JSON.stringify({
					version: 3,
					salt: "s".repeat(32),
					units: [repository],
					servers: [
						server("docs", {
							transport: "stdio",
							command: "npx",
							args: ["-y", "@acme/docs"],
							env: [
								{ name: "API_KEY", value: given("API_KEY", value) },
								{ name: "REGION", value: "eu" },
							],
							package: anNpxPackage("@acme/docs", {
								version: "1.2.0",
								digest: "sha512-one",
							}),
							also: [{ name: "note", value: "as it stands" }],
						}),
						server("tool", {
							transport: "stdio",
							command: "node",
							args: ["./server.js", `--token=${given("TOKEN", value)}`],
							env: [],
							binary: {
								kind: "hashed",
								path: "/usr/bin/node",
								sha256: hash("node"),
							},
							files: [
								{
									kind: "hashed",
									path: "/work/app/server.js",
									sha256: hash("server"),
								},
								{
									kind: "hashed",
									path: "/work/app/helper.sh",
									sha256: hash("helper"),
								},
							],
							also: [{ name: "helper", value: "./helper.sh" }],
						}),
						server("web", {
							transport: "http",
							url: `https://example.com/mcp?key=${given("K", value)}`,
							headers: [],
						}),
					],
				}),
			);
			const { trust, refused } = loaded();
			expect(refused).toBeUndefined();
			expect(JSON.stringify(trust.grants())).not.toContain(value);
			expect(readFileSync(file(), "utf8")).not.toContain(value);
			const files = new Map([["/work/app/.mcp.json", config(value)]]);
			for (const each of [trust, load()])
				await each.check(machineWith(files), "/work/app", ASKER, CLAUDE);
			expect(requests).toEqual([]);
			files.set("/work/app/.mcp.json", config(`${value}2`));
			await load().check(machineWith(files), "/work/app", ASKER, CLAUDE);
			expect(servers()).toEqual(["docs", "tool", "web"]);
			expect(JSON.stringify(requests)).not.toContain(value);
		});

		it("takes no server whose identity it cannot read", () => {
			writeFileSync(
				file(),
				JSON.stringify({
					version: 3,
					salt: "s".repeat(32),
					units: [repository],
					servers: [
						{
							machine: "local",
							key: "k",
							server: {
								name: "docs",
								file: "/work/app/.mcp.json",
								identity: { transport: "stdio", command: 7 },
							},
							grantedAt: null,
						},
					],
				}),
			);
			const { trust, refused } = loaded();
			// It costs itself alone.
			expect(trust.grants().map(({ kind }) => kind)).toEqual(["unit"]);
			expect(refused?.detail).toContain("1 番目の MCP サーバーの信頼");
			expect(loaded().refused).toBeUndefined();
		});

		describe.each([3, 4])(
			"a server of version %i that is not one kind",
			(version) => {
				const stdio = { transport: "stdio", command: "npx", args: [], env: [] };
				const http = {
					transport: "http",
					url: "https://example.com",
					headers: [],
				};
				it.each<[string, object]>([
					[
						"a program with an address",
						{ ...stdio, url: "https://example.com" },
					],
					["a program with headers", { ...stdio, headers: [] }],
					["an address with a command", { ...http, command: "npx" }],
					["an address with arguments", { ...http, args: [] }],
					["an address with an environment", { ...http, env: [] }],
					["an address with a folder", { ...http, cwd: "/work/app" }],
					["a program without its command", { ...stdio, command: undefined }],
					["a program without its arguments", { ...stdio, args: undefined }],
					["an address without where", { ...http, url: undefined }],
					["a field nobody writes", { ...stdio, shell: "sh -c x" }],
					["another way to talk", { ...stdio, transport: "sse" }],
					["no way to talk", { ...stdio, transport: undefined }],
				])("is not trusted, and costs itself alone: %s", (_what, identity) => {
					const server = (name: string, one: object) => ({
						machine: "local",
						key: name,
						server: { name, file: "/work/app/.mcp.json", identity: one },
						grantedAt: null,
					});
					writeFileSync(
						file(),
						JSON.stringify({
							version,
							salt: "s".repeat(32),
							units: [repository],
							servers: [
								server("program", stdio),
								server("odd", identity),
								server("address", http),
							],
						}),
					);
					const { trust, refused } = loaded();
					expect(
						trust
							.grants()
							.flatMap((one) =>
								one.kind === "mcp-server" ? [one.server.name] : [],
							),
					).toEqual(["program", "address"]);
					expect(refused?.detail).toContain("2 番目の MCP サーバーの信頼");
				});
			},
		);

		it("moves a file it cannot read aside and says so", () => {
			writeFileSync(
				file(),
				JSON.stringify({ version: 1, folders: { nope: {} } }),
			);
			const loaded = loadTrust(file(), {
				ask: () => Promise.resolve({ kind: "answered", answers: [] }),
			});
			expect(loaded.refused?.detail).toMatch(/\.corrupt[^ ]* に移し/);
			expect(loaded.dropped).toEqual([]);
		});
	});
});
