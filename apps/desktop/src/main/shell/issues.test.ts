/**
 * What "which clone?" means once worktrees are in the picture.
 *
 * A worktree is the same repository checked out somewhere else, so the flow's
 * first question is about *repositories* and the second is about places within
 * one. These pin the fold: directories the search reached are grouped by the
 * identity git gives them, and each repository's places come from
 * `git worktree list` rather than from whatever the search happened to see.
 */

import { fakeOf } from "../../model/fake.testKit.js";
import type { Workspace } from "../../model/workspace.js";
import type { RequestedLocation } from "../../model/location.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig, type Config } from "../../model/config.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { localRuntime } from "../runtime/registry.js";
import { runGit, type GitCommand } from "./git.js";
import { cloneForAssignment, findClones } from "./issues.js";
import type { IssueRepository } from "../../ipc/workspaceOpening.js";
import { CancellationToken } from "../terminal/ports.js";

/**
 * The `git` on PATH, as git.test.ts and worktreeFolder.test.ts run it — not
 * `/usr/bin/git`, which on macOS is xcrun's shim: its first lookup on a fresh
 * CI runner takes seconds, which the first test here paid alone and ran out
 * of time on. A repository made in a test belongs to nobody, so it reads
 * neither the machine's identity nor its hooks.
 */
const GIT: GitCommand = {
	runtime: localRuntime(),
	git: "git",
	addedEnvironment: {
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
	},
};
const ISSUE = { owner: "example", repository: "widget", number: 128 };

let root: string;

async function git(cwd: string, ...args: string[]): Promise<void> {
	await runGit(GIT, args, { cwd });
}

/** A repository with `origin` pointing at the Issue's repository. */
async function repository(name: string): Promise<string> {
	const path = join(root, name);
	mkdirSync(path, { recursive: true });
	await git(path, "init", "-q", ".");
	await git(path, "config", "user.email", "a@b.c");
	await git(path, "config", "user.name", "t");
	await git(path, "commit", "-q", "--allow-empty", "-m", "init");
	await git(
		path,
		"remote",
		"add",
		"origin",
		"https://github.com/example/widget.git",
	);
	return path;
}

function configWith(): Config {
	return {
		...defaultConfig(),
		workspace_sources: [
			{
				type: "filesystem",
				id: "scratch",
				path: root,
				min_depth: 1,
				max_depth: 1,
				kinds: ["directory"],
				include_hidden: false,
				exclude_names: [],
			},
		],
	};
}

beforeEach(() => {
	root = makeScratchDir("issues");
});

afterEach(() => {
	removeScratchDir(root);
});

describe("finding the clones of an Issue's repository", () => {
	it("folds a repository and its worktrees into one repository", async () => {
		const main = await repository("widget");
		await git(
			main,
			"worktree",
			"add",
			"-q",
			"-b",
			"feature/9-old",
			join(root, "widget_feature_9-old"),
		);

		const { repositories: found } = await findClones(
			configWith(),
			() => Promise.resolve(GIT),
			ISSUE,
			[],
		);

		// One repository, not two directories.
		expect(found).toHaveLength(1);
		expect(found[0]?.place.path).toBe(main);
		expect(found[0]?.worktrees.map((w) => w.branch)).toEqual([
			expect.anything(),
			"feature/9-old",
		]);
		// The repository itself leads, and says so.
		expect(found[0]?.worktrees[0]?.isMainWorktree).toBe(true);
		expect(found[0]?.worktrees[1]?.isMainWorktree).toBe(false);
	});

	it("lists a worktree no source can see", async () => {
		// git knows every worktree there is; the search only knows the ones a
		// source reaches and whose name follows the convention.
		const main = await repository("widget");
		const hidden = makeScratchDir("elsewhere");
		try {
			await git(
				main,
				"worktree",
				"add",
				"-q",
				"-b",
				"feature/9-hidden",
				join(hidden, "somewhere"),
			);

			const { repositories: found } = await findClones(
				configWith(),
				() => Promise.resolve(GIT),
				ISSUE,
				[],
			);

			expect(found[0]?.worktrees.map((w) => w.branch)).toContain(
				"feature/9-hidden",
			);
		} finally {
			removeScratchDir(hidden);
		}
	});

	it("keeps two independent clones apart", async () => {
		const first = await repository("widget");
		const second = await repository("widget_two");
		// Named so the search reaches it; what makes them separate is that git
		// gives each its own main worktree.
		const { repositories: found } = await findClones(
			configWith(),
			() => Promise.resolve(GIT),
			ISSUE,
			[],
		);
		expect(found.map((entry) => entry.place.path).toSorted()).toEqual(
			[first, second].toSorted(),
		);
	});

	it("says which source did not answer, beside what the others found", async () => {
		const main = await repository("widget");
		const config = configWith();
		const { repositories, unanswered } = await findClones(
			{
				...config,
				workspace_sources: [
					...config.workspace_sources,
					{
						type: "command",
						id: "repos",
						command: ["false"],
						timeout_ms: 30_000,
					},
				],
			},
			() => Promise.resolve(GIT),
			ISSUE,
			[],
		);
		expect(repositories.map((one) => one.place.path)).toEqual([main]);
		expect(unanswered?.shown).toContain(
			"「repos」: false が終了コード 1 で終わりました。",
		);
	});

	it("finds the clone behind any number of folders of the name", async () => {
		const clone = await repository("widget_last");
		const { repositories: found } = await findClones(
			{
				...defaultConfig(),
				workspace_sources: [
					{
						type: "command",
						id: "many",
						// Two hundred that are gone since they were listed, then the clone.
						command: [
							"sh",
							"-c",
							`seq -f '${root}/gone/widget_%g' 200; echo '${clone}'`,
						],
						timeout_ms: 30_000,
					},
				],
			},
			() => Promise.resolve(GIT),
			ISSUE,
			[],
		);
		expect(found.map((entry) => entry.place.path)).toEqual([clone]);
	});

	it("asks whose clone it is once, however many worktrees it has", async () => {
		const main = await repository("widget");
		for (const name of ["one", "two", "three"])
			await git(
				main,
				"worktree",
				"add",
				"-q",
				"-b",
				name,
				join(root, `widget_${name}`),
			);
		const ran: string[] = [];
		const runtime = new Proxy(GIT.runtime, {
			get(target, property) {
				if (property === "exec")
					return (request: Parameters<typeof target.exec>[0]) => {
						ran.push(request.argv.slice(1).join(" "));
						return target.exec(request);
					};
				const value: unknown = Reflect.get(target, property, target);
				return typeof value === "function"
					? (value.bind(target) as unknown)
					: value;
			},
		});
		const { repositories: found } = await findClones(
			configWith(),
			() => Promise.resolve({ ...GIT, runtime }),
			ISSUE,
			[],
		);
		expect(found[0]?.worktrees).toHaveLength(4);
		expect(ran.toSorted()).toEqual([
			"remote",
			"remote get-url origin",
			...Array.from({ length: 4 }, () => "worktree list --porcelain"),
		]);
	});
});

/**
 * A clone that is not on this machine.
 *
 * The search walks this Mac's disk, so everything it finds is here. What can
 * be anywhere is a Workspace that is already open, and it arrives with the
 * machine it is on — because a path is not an identity: two hosts can both
 * have `/srv/app`, and a candidate read with the wrong machine's git is
 * answered "not a repository" and silently dropped.
 *
 * These use a real directory under two host labels, because what is being
 * pinned is which place each git was resolved from and which place ends up on
 * the answer. Whether a host is reachable is `SshRuntime`'s to say, and it
 * says it in its own tests.
 */
describe("a clone on another machine", () => {
	it("is inspected with the git of the machine it names", async () => {
		const here = await repository("widget");
		const asked: string[] = [];
		const { repositories: found } = await findClones(
			configWith(),
			(place) => {
				asked.push(
					place.kind === "ssh" ? `${place.host}:${place.path}` : place.path,
				);
				return Promise.resolve(GIT);
			},
			ISSUE,
			[{ kind: "ssh", host: "build.example.com", path: here }],
		);
		// The candidate was resolved from its own place, not from a path with
		// the machine dropped off it.
		expect(asked).toContain(`build.example.com:${here}`);
		// And the place travels onto the answer, so the worktree the flow makes
		// next lands on the machine the repository is on.
		expect(found.map((entry) => entry.place)).toContainEqual({
			kind: "ssh",
			host: "build.example.com",
			path: here,
		});
	});

	it("keeps two hosts with the same path apart", async () => {
		// The whole reason a place and not a path. Folded by path alone these
		// would be one repository, and choosing it would open a folder on
		// whichever of the two machines happened to be inspected first.
		const here = await repository("widget");
		const { repositories: found } = await findClones(
			configWith(),
			() => Promise.resolve(GIT),
			ISSUE,
			[
				{ kind: "ssh", host: "one.example.com", path: here },
				{ kind: "ssh", host: "two.example.com", path: here },
			],
		);
		expect(
			found
				.flatMap((entry) =>
					entry.place.kind === "ssh" ? [entry.place.host] : [],
				)
				.toSorted(),
		).toEqual(["one.example.com", "two.example.com"]);
	});
});

describe("a lookup that is abandoned", () => {
	it("stops at the next candidate rather than working through them all", async () => {
		await repository("widget");
		const cancel = new CancellationToken();
		// The person pressed Escape before the first git was asked for. What must
		// not happen is the lookup finishing anyway and answering as though the
		// question were still on screen.
		cancel.cancel();

		await expect(
			findClones(configWith(), () => Promise.resolve(GIT), ISSUE, [], cancel),
		).rejects.toThrow();
	});

	it("still answers normally when nothing cancels it", async () => {
		// The other half, so the test above is known to be about cancellation
		// and not about the fixture.
		const main = await repository("widget");
		const { repositories: found } = await findClones(
			configWith(),
			() => Promise.resolve(GIT),
			ISSUE,
			[],
			new CancellationToken(),
		);
		expect(found.map((f) => f.place.path)).toEqual([main]);
	});
});

describe("the clone issue assign works in", () => {
	const WIDGET = { owner: "example", repository: "widget" };
	const clone = (
		place: RequestedLocation,
		worktrees: readonly RequestedLocation[] = [],
	): IssueRepository => ({
		place,
		worktrees: worktrees.map((tree) => ({
			place: tree,
			branch: undefined,
			isMainWorktree: false,
		})),
	});
	const open = (id: string, location: RequestedLocation) =>
		fakeOf<Workspace>("Workspace", { id, location });
	/** The one rule, over what a search of every source found. */
	const cloneAmong = (
		repositories: readonly IssueRepository[],
		open: readonly Workspace[],
		named: string | undefined,
	) =>
		cloneForAssignment(
			WIDGET,
			{ repositories, unanswered: undefined },
			open,
			named,
		);
	const here = (path: string) => clone({ kind: "local", path });
	const on = (host: string, path: string) => clone({ kind: "ssh", host, path });

	it("is the one clone on this machine", () => {
		expect(cloneAmong([here("/src/widget")], [], undefined)).toEqual({
			kind: "local",
			path: "/src/widget",
		});
	});

	it("is this machine's over a host's, when both have one", () => {
		expect(
			cloneAmong(
				[on("devbox", "/home/u/widget"), here("/src/widget")],
				[],
				undefined,
			),
		).toEqual({ kind: "local", path: "/src/widget" });
	});

	it("is the host's, its machine with it, when this machine has none", () => {
		expect(cloneAmong([on("devbox", "/home/u/widget")], [], undefined)).toEqual(
			{ kind: "ssh", host: "devbox", path: "/home/u/widget" },
		);
	});

	it("is the named Workspace's, on a host, over this machine's", () => {
		const remote = clone(
			{ kind: "ssh", host: "devbox", path: "/home/u/widget" },
			[{ kind: "ssh", host: "devbox", path: "/home/u/widget_feature_1" }],
		);
		expect(
			cloneAmong(
				[here("/src/widget"), remote],
				[
					open("w-remote", {
						kind: "ssh",
						host: "devbox",
						path: "/home/u/widget_feature_1",
					}),
				],
				"w-remote",
			),
		).toEqual({ kind: "ssh", host: "devbox", path: "/home/u/widget" });
	});

	it("is refused when the named Workspace is in none of the clones", () => {
		expect(() =>
			cloneAmong(
				[here("/src/widget")],
				[open("w-x", { kind: "local", path: "/src/other" })],
				"w-x",
			),
		).toThrow(
			"Workspace w-x (/src/other) is not in a clone of example/widget that git confirms.",
		);
	});

	it("is the host's clone open as a Workspace, over this machine's that is not", () => {
		const remote = clone(
			{ kind: "ssh", host: "devbox", path: "/home/u/widget" },
			[{ kind: "ssh", host: "devbox", path: "/home/u/widget_feature_1" }],
		);
		expect(
			cloneAmong(
				[here("/src/widget"), remote],
				[
					open("w-remote", {
						kind: "ssh",
						host: "devbox",
						path: "/home/u/widget_feature_1",
					}),
				],
				undefined,
			),
		).toEqual({ kind: "ssh", host: "devbox", path: "/home/u/widget" });
	});

	it("is the one open clone, however many of its worktrees are open", () => {
		const local = clone({ kind: "local", path: "/src/widget" }, [
			{ kind: "local", path: "/src/widget_feature_1" },
		]);
		expect(
			cloneAmong(
				[local, here("/other/widget")],
				[
					open("w-1", { kind: "local", path: "/src/widget" }),
					open("w-2", { kind: "local", path: "/src/widget_feature_1" }),
				],
				undefined,
			),
		).toEqual({ kind: "local", path: "/src/widget" });
	});

	it("is refused, naming them and their Workspaces, when it is open in several clones", () => {
		expect(() =>
			cloneAmong(
				[here("/src/widget"), on("devbox", "/home/u/widget")],
				[
					open("w-1", { kind: "local", path: "/src/widget" }),
					open("w-2", { kind: "ssh", host: "devbox", path: "/home/u/widget" }),
				],
				undefined,
			),
		).toThrow(
			"example/widget is open as a Workspace in 2 clones, and issue assign does not pick one: /src/widget (Workspace w-1), devbox:/home/u/widget (Workspace w-2). Name one with --workspace <id>; for a clone with no open Workspace, 'devhub --tell workspace open <path>' opens one first and --workspace then picks it.",
		);
	});

	it("is refused, naming them, when none is open and this machine has several — a host's is not taken instead", () => {
		expect(() =>
			cloneAmong(
				[
					here("/src/widget"),
					here("/other/widget"),
					on("devbox", "/home/u/widget"),
				],
				[],
				undefined,
			),
		).toThrow(
			"example/widget has 2 clones on this machine, and issue assign does not pick one: /src/widget (no open Workspace), /other/widget (no open Workspace). Name one with --workspace <id>; for a clone with no open Workspace, 'devhub --tell workspace open <path>' opens one first and --workspace then picks it.",
		);
	});

	it("is refused, naming them with their hosts, when none is open, only hosts have it and several do", () => {
		expect(() =>
			cloneAmong(
				[on("devbox", "/home/u/widget"), on("buildbox", "/srv/widget")],
				[],
				undefined,
			),
		).toThrow(
			/^example\/widget has 2 clones on SSH hosts, and issue assign does not pick one: devbox:\/home\/u\/widget \(no open Workspace\), buildbox:\/srv\/widget \(no open Workspace\)\./u,
		);
	});

	it("is refused when there is none", () => {
		expect(() => cloneAmong([], [], undefined)).toThrow(
			/^no clone of example\/widget was found.*\(an SSH one is only seen while it is open\)\.$/u,
		);
	});

	it("is refused with the sources that did not answer, where one may be", () => {
		const unanswered = {
			message: "Not every workspace source answered.",
			shown: "答えなかったソースがあります。",
		};
		const refused = () =>
			cloneForAssignment(
				WIDGET,
				{ repositories: [], unanswered },
				[],
				undefined,
			);
		expect(refused).toThrow(
			/^no clone of example\/widget was found.* Not every workspace source answered\.$/u,
		);
		expect(refused).toThrow(
			expect.objectContaining({
				shown: expect.stringMatching(/答えなかったソースがあります。$/u),
			}),
		);
	});
});
