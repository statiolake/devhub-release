import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TrustItemWire } from "../../ipc/trust.js";
import type { Runtime, RuntimeId } from "../runtime/runtime.js";
import type { FolderIdentity } from "./folderIdentity.js";
import {
	canStartWithout,
	FolderTrust,
	FolderTrustRefused,
	parentChoices,
	type TrustAnswer,
	type TrustOutcome,
	type TrustRequest,
	trustUnitOf,
	withProjectTrust,
} from "./folderTrust.js";
import type { McpProbe } from "./mcpIdentity.js";

const MCP = JSON.stringify({
	mcpServers: {
		docs: { command: "npx", args: ["-y", "@acme/docs"] },
		web: { url: "https://example.com/mcp", headers: { Authorization: "x" } },
	},
});

/**
 * A machine of files: `files` by path, `links` a symlinked folder to where
 * it really is. Folders are every prefix of a file, and every link.
 */
function machineWith(
	files: Map<string, string>,
	links: Map<string, string> = new Map(),
): Runtime {
	const real = (path: string): string => {
		for (const [link, target] of links) {
			if (path === link || path.startsWith(`${link}/`))
				return real(target + path.slice(link.length));
		}
		return path;
	};
	return {
		where: "",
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
		readTextFile: (path: string) => {
			const text = files.get(real(path));
			return text === undefined
				? Promise.reject(new Error(`no ${path}`))
				: Promise.resolve(text);
		},
		realpath: (path: string) => Promise.resolve(real(path)),
	} as unknown as Runtime;
}

/** The registries and files a probe answers from, changeable mid-test. */
interface World {
	npm: Map<string, { version: string; digest: string }>;
	files: Map<string, string>;
}

function probeOf(world: World): McpProbe {
	return {
		realFile: (path) =>
			Promise.resolve(world.files.has(path) ? path : undefined),
		sha256: (path) =>
			Promise.resolve(
				createHash("sha256")
					.update(world.files.get(path) ?? "")
					.digest("hex"),
			),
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
function identify(
	_runtime: Runtime,
	_machine: RuntimeId,
	root: string,
): Promise<FolderIdentity> {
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

const CLAUDE = { cli: "claude", partial: true } as const;
const CURSOR = { cli: "cursor", partial: false } as const;

describe("trustUnitOf", () => {
	it("is the repository, by its common git dir, for its tops and committed subfolders", async () => {
		for (const root of ["/work/app", "/work/app/sub", "/work/app-wt"]) {
			expect(
				trustUnitOf(
					"local",
					root,
					await identify({} as Runtime, "local", root),
				),
			).toEqual({
				kind: "repository",
				machine: "local",
				commonDir: "/work/app/.git",
				worktree: "/work/app",
			});
		}
	});

	it("is the folder itself outside a repository, where HEAD does not have it, and without git", async () => {
		expect(
			trustUnitOf(
				"local",
				"/work/app/scratch",
				await identify({} as Runtime, "local", "/work/app/scratch"),
			),
		).toEqual({
			kind: "folder",
			machine: "local",
			path: "/work/app/scratch",
			reason: "untracked",
		});
		expect(
			trustUnitOf("ssh:box", "/srv/x", {
				kind: "none",
				reason: "git-unavailable",
			}),
		).toEqual({
			kind: "folder",
			machine: "ssh:box",
			path: "/srv/x",
			reason: "git-unavailable",
		});
	});

	it("names a bare repository by its git directory", () => {
		expect(
			trustUnitOf("local", "/srv/repo.git", {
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

describe("FolderTrust", () => {
	let directory: string;
	let requests: TrustRequest[];
	let answer: (item: TrustItemWire) => TrustAnswer;
	let world: World;
	const file = () => join(directory, "folder-trust.json");
	const loaded = () =>
		FolderTrust.load(file(), {
			ask: (request) => {
				requests.push(request);
				return Promise.resolve(request.items.map((item) => answer(item)));
			},
			identify,
			workTree: unasked,
			probe: () => probeOf(world),
			now: () => new Date("2026-11-30T09:00:00.000Z"),
		});
	const load = () => loaded().trust;
	const items = () => requests.flatMap((request) => request.items);
	const servers = () =>
		items().flatMap((item) =>
			item.kind === "mcp-server" ? [item.server.name] : [],
		);

	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), "folder-trust-"));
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
	afterEach(() => rmSync(directory, { recursive: true, force: true }));

	it("asks about a repository the first time only, and remembers it across a restart", async () => {
		const runtime = machineWith(new Map());
		await load().check(runtime, "local", "/work/app", "Reviewer", CLAUDE);
		await load().check(runtime, "local", "/work/app", "Reviewer", CLAUDE);
		expect(requests).toHaveLength(1);
		expect(requests[0]?.items[0]).toMatchObject({
			kind: "unit",
			folder: "/work/app",
			realFolder: "/work/app",
			ancestors: ["/work"],
		});
	});

	it("says whether a folder is trusted without asking (a Workspace's settings read it)", async () => {
		const runtime = machineWith(new Map());
		const trust = load();
		expect(await trust.trusted(runtime, "local", "/work/app")).toBe(false);
		await trust.check(runtime, "local", "/work/app", "x", CLAUDE);
		expect(await trust.trusted(runtime, "local", "/work/app/sub")).toBe(true);
		expect(await trust.trusted(runtime, "local", "/work/other")).toBe(false);
		expect(requests).toHaveLength(1);
	});

	it("covers the repository's committed subfolders and its worktrees, and nothing else", async () => {
		const runtime = machineWith(new Map());
		const trust = load();
		await trust.check(runtime, "local", "/work/app", "x", CLAUDE);
		await trust.check(runtime, "local", "/work/app/sub", "x", CLAUDE);
		await trust.check(runtime, "local", "/work/app-wt", "x", CLAUDE);
		expect(requests).toHaveLength(1);
		await trust.check(runtime, "local", "/work/app/scratch", "x", CLAUDE);
		await trust.check(runtime, "local", "/work/other", "x", CLAUDE);
		expect(requests).toHaveLength(3);
	});

	it("tells Codex the repository's top only when the start is covered by the repository's trust", async () => {
		const runtime = machineWith(new Map());
		const trust = load();
		const sub = await trust.check(runtime, "local", "/work/app/sub", "x", {
			cli: "codex",
			partial: true,
		});
		expect(sub.projectRoot).toBe("/work/app");
		const scratch = await trust.check(
			runtime,
			"local",
			"/work/app/scratch",
			"x",
			{ cli: "codex", partial: true },
		);
		expect(scratch.projectRoot).toBe("/work/app/scratch");
	});

	it("refuses, visibly, when the repository is declined, and asks again next time", async () => {
		answer = () => ({ trusted: false });
		const runtime = machineWith(new Map());
		await expect(
			load().check(runtime, "local", "/work/app", "x", CLAUDE),
		).rejects.toThrow(FolderTrustRefused);
		await expect(
			load().check(runtime, "local", "/work/app", "x", CLAUDE),
		).rejects.toThrow(/the repository \/work\/app is not trusted/);
		expect(requests).toHaveLength(2);
	});

	describe("MCP servers", () => {
		const runtime = () => machineWith(new Map([["/work/app/.mcp.json", MCP]]));

		it("asks one row per server, with its identity, in the same request as the folder", async () => {
			await load().check(runtime(), "local", "/work/app", "x", CLAUDE);
			expect(requests).toHaveLength(1);
			expect(items().map((item) => item.kind)).toEqual([
				"unit",
				"mcp-server",
				"mcp-server",
			]);
			const docs = items()[1];
			expect(docs).toMatchObject({
				kind: "mcp-server",
				required: false,
				changed: false,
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
			await trust.check(runtime(), "local", "/work/app", "x", CLAUDE);
			await trust.check(runtime(), "local", "/work/app", "x", CLAUDE);
			expect(requests).toHaveLength(1);
			// The same two servers in another trusted folder: nothing to ask.
			answer = () => ({ trusted: true });
			await trust.check(
				machineWith(new Map([["/work/other/.mcp.json", MCP]])),
				"local",
				"/work/other",
				"x",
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
				"local",
				"/work/app",
				"x",
				CLAUDE,
			);
			expect(outcome.leftOut.map((server) => server.name)).toEqual(["docs"]);
			expect(outcome.servers).toHaveLength(2);
			requests = [];
			await load().check(runtime(), "local", "/work/app", "x", CLAUDE);
			expect(servers()).toEqual(["docs"]);
		});

		it("refuses the start when the CLI cannot be started on some servers only", async () => {
			const cursor = machineWith(
				new Map([["/work/app/.cursor/mcp.json", MCP]]),
			);
			answer = (item) => ({ trusted: item.kind === "unit" });
			await expect(
				load().check(cursor, "local", "/work/app", "x", CURSOR),
			).rejects.toThrow(/the MCP server docs .* not trusted/);
			expect(
				items().every((item) => (item.kind === "unit" ? true : item.required)),
			).toBe(true);
		});

		it("never remembers a server trusted without its folder", async () => {
			answer = (item) => ({ trusted: item.kind === "mcp-server" });
			await expect(
				load().check(runtime(), "local", "/work/app", "x", CLAUDE),
			).rejects.toThrow(FolderTrustRefused);
			expect(load().grants()).toEqual([]);
		});

		it("asks again when an unpinned package resolves to a new release, saying it changed", async () => {
			const trust = load();
			await trust.check(runtime(), "local", "/work/app", "x", CLAUDE);
			world.npm.set("@acme/docs", { version: "1.3.0", digest: "sha512-two" });
			requests = [];
			await trust.check(runtime(), "local", "/work/app", "x", CLAUDE);
			expect(items()).toEqual([
				expect.objectContaining({
					kind: "mcp-server",
					changed: true,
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
			const trust = FolderTrust.load(file(), {
				ask: (request) => {
					requests.push(request);
					return Promise.resolve(request.items.map(() => ({ trusted: true })));
				},
				identify,
				workTree: unasked,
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
			await trust.check(runtime(), "local", "/work/app", "x", CLAUDE);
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
			await trust.check(runtime(), "local", "/work/app", "x", CLAUDE);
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
			await trust.check(machine, "local", "/work/app", "x", CLAUDE);
			expect(items()[1]).toMatchObject({
				server: { identity: { package: { pinned: true } } },
			});
			// A newer release of the unpinned tag changes nothing for the pin.
			world.npm.set("@acme/docs", { version: "9.0.0", digest: "sha512-new" });
			requests = [];
			await trust.check(machine, "local", "/work/app", "x", CLAUDE);
			expect(requests).toEqual([]);
			// The same version republished under another integrity is another thing.
			world.npm.set("@acme/docs@1.2.0", {
				version: "1.2.0",
				digest: "sha512-tampered",
			});
			await trust.check(machine, "local", "/work/app", "x", CLAUDE);
			expect(servers()).toEqual(["docs"]);
		});

		it("asks again when a local server's binary changes", async () => {
			const local = JSON.stringify({
				mcpServers: { tool: { command: "./bin/tool", args: ["--stdio"] } },
			});
			const machine = machineWith(new Map([["/work/app/.mcp.json", local]]));
			world.files.set("/work/app/bin/tool", "v1");
			const trust = load();
			await trust.check(machine, "local", "/work/app", "x", CLAUDE);
			expect(items()[1]).toMatchObject({
				server: {
					identity: {
						binary: {
							kind: "hashed",
							path: "/work/app/bin/tool",
							sha256: createHash("sha256").update("v1").digest("hex"),
						},
					},
				},
			});
			requests = [];
			await trust.check(machine, "local", "/work/app", "x", CLAUDE);
			expect(requests).toEqual([]);
			world.files.set("/work/app/bin/tool", "v2");
			await trust.check(machine, "local", "/work/app", "x", CLAUDE);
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
			await trust.check(machineWith(files), "local", "/work/app", "x", CLAUDE);
			const written = readFileSync(file(), "utf8");
			expect(written).not.toContain(secret);
			expect(written).toContain('"REGION"');
			files.set(
				"/work/app/.mcp.json",
				config("sk-live-another-key-0123456789abcd"),
			);
			requests = [];
			await trust.check(machineWith(files), "local", "/work/app", "x", CLAUDE);
			expect(servers()).toEqual(["db"]);
		});

		it("finds Claude's .mcp.json above the folder, past the repository's top", async () => {
			const machine = machineWith(new Map([["/work/.mcp.json", MCP]]));
			await load().check(machine, "local", "/work/app/sub", "x", CLAUDE);
			expect(servers()).toEqual(["docs", "web"]);
			requests = [];
			// Cursor reads only the folder's own.
			await load().check(machine, "local", "/work/app/sub", "x", CURSOR);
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
			await load().check(machine, "local", "/work/app/sub", "x", {
				cli: "codex",
				partial: true,
			});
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
			await load().check(machine, "local", "/work/app", "x", {
				cli: "opencode",
				partial: true,
			});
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

		it("fails the start for a file it cannot show", async () => {
			await expect(
				load().check(
					machineWith(new Map([["/work/app/.mcp.json", "{"]])),
					"local",
					"/work/app",
					"x",
					CLAUDE,
				),
			).rejects.toThrow(/is not valid JSON/);
		});
	});

	describe("parent grants", () => {
		const under =
			(parent: string) =>
			(item: TrustItemWire): TrustAnswer =>
				item.kind === "unit" ? { trusted: true, parent } : { trusted: true };

		it("covers every folder and repository beneath it on that machine, and nothing beside it", async () => {
			answer = under("/work");
			const runtime = machineWith(new Map());
			const trust = load();
			await trust.check(runtime, "local", "/work/app", "x", CLAUDE);
			expect(trust.grants()).toEqual([
				expect.objectContaining({
					kind: "unit",
					unit: { kind: "parent", machine: "local", path: "/work" },
				}),
			]);
			requests = [];
			await trust.check(runtime, "local", "/work/other", "x", CLAUDE);
			await trust.check(runtime, "local", "/work/app/scratch", "x", CLAUDE);
			expect(requests).toEqual([]);
			// Not a sibling that only starts with the same letters.
			answer = () => ({ trusted: true });
			await trust.check(runtime, "local", "/workshop", "x", CLAUDE);
			// Not the same path on another machine.
			await trust.check(runtime, "ssh:box", "/work/other", "x", CLAUDE);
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
			await trust.check(runtime, "local", "/work/other", "x", CLAUDE);
			requests = [];
			answer = () => ({ trusted: true });
			await trust.check(runtime, "local", "/home/me/app-link", "x", CLAUDE);
			expect(requests).toEqual([]);
			await trust.check(runtime, "local", "/work/out", "x", CLAUDE);
			expect(items()).toEqual([
				expect.objectContaining({
					kind: "unit",
					folder: "/work/out",
					realFolder: "/elsewhere/thing",
					ancestors: ["/elsewhere"],
				}),
			]);
		});

		it("refuses a parent that is not above the folder", async () => {
			answer = under("/elsewhere");
			await expect(
				load().check(machineWith(new Map()), "local", "/work/app", "x", CLAUDE),
			).rejects.toThrow(/not a folder above/);
		});

		it("is added from Settings by its real path, and never for /", async () => {
			const runtime = machineWith(
				new Map(),
				new Map([["/home/me/w", "/work"]]),
			);
			const trust = load();
			await trust.trustParent(runtime, "local", "/home/me/w");
			expect(trust.grants()).toEqual([
				expect.objectContaining({
					unit: { kind: "parent", machine: "local", path: "/work" },
				}),
			]);
			await expect(trust.trustParent(runtime, "local", "/")).rejects.toThrow(
				/below \//,
			);
			await trust.check(runtime, "local", "/work/app", "x", CLAUDE);
			expect(requests).toEqual([]);
		});
	});

	it("puts one question to the person for Agents asking at once in one folder", async () => {
		const runtime = machineWith(new Map());
		const trust = load();
		await Promise.all([
			trust.check(runtime, "local", "/work/app", "A", CLAUDE),
			trust.check(runtime, "local", "/work/app", "B", CLAUDE),
		]);
		expect(requests).toHaveLength(1);
	});

	it("lists what it remembers, with when, and forgets what is revoked", async () => {
		const trust = load();
		await trust.check(
			machineWith(new Map([["/work/app/.mcp.json", MCP]])),
			"local",
			"/work/app",
			"x",
			CLAUDE,
		);
		const grants = trust.grants();
		expect(grants.map((grant) => grant.kind)).toEqual([
			"unit",
			"mcp-server",
			"mcp-server",
		]);
		expect(grants[0]?.grantedAt).toBe("2026-11-30T09:00:00.000Z");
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
				machine: "local",
				commonDir: "/work/app/.git",
				worktree: "/work/app",
			},
			grantedAt: "2026-11-01T00:00:00.000Z",
		};
		const approval = {
			machine: "local",
			folder: "/work/app",
			digest: "0".repeat(64),
			files: [".mcp.json"],
			servers: [],
			grantedAt: "2026-11-01T00:00:00.000Z",
		};
		const grantedBefore = (machine: string, path: string) => ({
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
				`${file()}: dropped the trust of the folder /srv/x on ssh:box, granted before trust followed repositories (version 1); it is asked about again at its next open.`,
			]);
			expect(trust.grants()).toEqual([]);
			expect(written()).toMatchObject({ version: 3, units: [], servers: [] });
			expect(written()).not.toHaveProperty("legacyConfigs");
			expect(loaded().dropped).toEqual([]);
			await trust.check(
				machineWith(new Map()),
				"local",
				"/work/app",
				"x",
				CLAUDE,
			);
			expect(requests).toHaveLength(1);
		});

		it("version 2: keeps its grants but a version-1 folder's and its configuration approvals, and asks per server", async () => {
			writeFileSync(
				file(),
				JSON.stringify({
					version: 2,
					units: [repository, grantedBefore("local", "/work/old")],
					configs: [approval],
				}),
			);
			const { trust, dropped } = loaded();
			expect(dropped).toEqual([
				`${file()}: dropped the trust of the folder /work/old, granted before trust followed repositories (version 1); it is asked about again at its next open.`,
				`${file()}: dropped the approval of the whole MCP and hook configuration of /work/app, made before servers were trusted one by one (version 2); its servers are asked about again at the next Agent start there.`,
			]);
			expect(written()).toMatchObject({ version: 3, units: [repository] });
			await trust.check(
				machineWith(new Map([["/work/app/.mcp.json", MCP]])),
				"local",
				"/work/app",
				"x",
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
						{ ...grantedBefore("ssh:box", "/srv/x"), fromVersion1: true },
					],
					servers: [],
					legacyConfigs: [approval],
				}),
			);
			const { trust, dropped } = loaded();
			expect(dropped).toEqual([
				`${file()}: dropped the trust of the folder /srv/x on ssh:box, granted before trust followed repositories (version 1); it is asked about again at its next open.`,
				`${file()}: dropped the approval of the whole MCP and hook configuration of /work/app, made before servers were trusted one by one (version 2); its servers are asked about again at the next Agent start there.`,
			]);
			expect(trust.grants().map((grant) => grant.id)).toEqual([
				"repository\0local\0/work/app/.git",
			]);
			expect(written()).toEqual({
				version: 3,
				salt: "s".repeat(32),
				units: [repository],
				servers: [],
			});
		});

		it("moves a file it cannot read aside and says so", () => {
			writeFileSync(
				file(),
				JSON.stringify({ version: 1, folders: { nope: {} } }),
			);
			const loaded = FolderTrust.load(file(), {
				ask: () => Promise.resolve([]),
				identify,
				workTree: unasked,
				probe: () => probeOf(world),
			});
			expect(loaded.refused).toMatch(/moved to .*\.corrupt/);
			expect(loaded.dropped).toEqual([]);
		});
	});
});

describe("starting a CLI with the trust given", () => {
	const server = (name: string) => ({
		name,
		file: "/w/a/.mcp.json",
		identity: { transport: "stdio" as const, command: "x" },
	});
	const outcome = (leftOut: string[]): TrustOutcome => ({
		servers: [],
		leftOut: leftOut.map(server),
		projectRoot: "/w/a",
	});
	const profile = (kind: string, args: string[] = [], env = new Map()) => ({
		kind,
		args,
		env: env as ReadonlyMap<string, string>,
	});

	it("marks Codex's project trusted by the repository's top, and turns off what is left out", () => {
		expect(
			withProjectTrust(profile("codex", ["-m", "x"]), outcome(["a.b", "c"]))
				.args,
		).toEqual([
			"-m",
			"x",
			"-c",
			'projects={"/w/a"={trust_level="trusted"}}',
			"-c",
			'mcp_servers={"a.b"={enabled=false},"c"={enabled=false}}',
		]);
	});

	it("gives Claude disabledMcpjsonServers, merged into a --settings object it already has", () => {
		expect(
			withProjectTrust(profile("claude", ["a"]), outcome([])).args,
		).toEqual(["a"]);
		expect(
			withProjectTrust(profile("claude", ["a"]), outcome(["docs"])).args,
		).toEqual(["a", "--settings", '{"disabledMcpjsonServers":["docs"]}']);
		expect(
			withProjectTrust(
				profile("claude", [
					"--settings",
					'{"model":"x","disabledMcpjsonServers":["old"]}',
				]),
				outcome(["docs"]),
			).args,
		).toEqual([
			"--settings",
			'{"model":"x","disabledMcpjsonServers":["old","docs"]}',
		]);
		expect(canStartWithout(profile("claude", ["--settings", "s.json"]))).toBe(
			false,
		);
	});

	it("gives opencode an OPENCODE_CONFIG_CONTENT turning them off, merged into one it has", () => {
		const env = withProjectTrust(
			profile(
				"opencode",
				[],
				new Map([["OPENCODE_CONFIG_CONTENT", '{"model":"m"}']]),
			),
			outcome(["docs"]),
		).env;
		expect(JSON.parse(env.get("OPENCODE_CONFIG_CONTENT") ?? "")).toEqual({
			model: "m",
			mcp: { docs: { enabled: false } },
		});
		expect(
			canStartWithout(
				profile("opencode", [], new Map([["OPENCODE_CONFIG_CONTENT", "nope"]])),
			),
		).toBe(false);
	});

	it("approves Cursor only with every server trusted", () => {
		expect(withProjectTrust(profile("cursor"), outcome([])).args).toEqual([
			"--trust",
			"--approve-mcps",
		]);
		expect(canStartWithout(profile("cursor"))).toBe(false);
		expect(() => withProjectTrust(profile("cursor"), outcome(["x"]))).toThrow();
	});
});
