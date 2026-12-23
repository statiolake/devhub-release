/**
 * Several gits writing one clone at once, with real git: DevHub's own
 * (`repositoryTurns.ts`), and somebody else's (`gitContention.ts`).
 *
 * `origin` moves before each race: git refuses the second of two fetches only
 * when there is something to update.
 */

import { spawn } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/failure.js";
import { localRuntime } from "../runtime/registry.js";
import type { ExecRequest, ExecResult, Runtime } from "../runtime/runtime.js";
import {
	ensureWorktree,
	fetchOriginFirst,
	switchRootBranch,
} from "./gitCheckouts.js";
import { runGit, type GitCommand } from "./git.js";
import {
	contentionIn,
	GitRefusal,
	pastOutsiders,
	readHolders,
} from "./gitContention.js";

const command: GitCommand = {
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

const NEW_BRANCH = { kind: "branch", create: true } as const;

let parent: string;
let origin: string;
let clone: string;
let seed: string;

const git = async (cwd: string, ...args: string[]): Promise<string> =>
	(await runGit(command, args, { cwd })).trim();

/** A commit somebody pushed to `origin` that the clone does not have, on `branches`. */
async function originMoves(...branches: string[]): Promise<string> {
	await git(seed, "commit", "--allow-empty", "-m", "moved");
	await git(
		seed,
		"push",
		"origin",
		"main",
		...branches.map((branch) => `main:refs/heads/${branch}`),
	);
	return git(seed, "rev-parse", "main");
}

/**
 * The same git, with every command it runs written down, and `before` waited
 * for in front of each. An answer from `before` stands in for git's. `looked`
 * is told each path DevHub has looked at, after it was answered.
 */
function watched(
	before: (args: readonly string[]) => Promise<ExecResult | void> | void = () =>
		undefined,
	looked: (path: string) => Promise<void> | void = () => undefined,
): { readonly command: GitCommand; readonly ran: string[] } {
	const ran: string[] = [];
	const real = localRuntime();
	const runtime = new Proxy(real, {
		get(target, key) {
			if (key === "exec")
				return async (request: ExecRequest) => {
					const args = request.argv.slice(1);
					ran.push(args.join(" "));
					return (await before(args)) ?? target.exec(request);
				};
			if (key === "stat")
				return async (path: string) => {
					const kind = await target.stat(path);
					await looked(path);
					return kind;
				};
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function"
				? (value.bind(target) as unknown)
				: value;
		},
	}) as Runtime;
	return { command: { ...command, runtime }, ran };
}

const count = (ran: readonly string[], start: string) =>
	ran.filter((line) => line.startsWith(start)).length;

const refusal = (stderr: string): ExecResult => ({
	code: 1,
	signal: null,
	stdout: Buffer.from(""),
	stderr: Buffer.from(stderr),
});

beforeEach(async () => {
	parent = await realpath(await mkdtemp(join(tmpdir(), "devhub-contention-")));
	origin = join(parent, "origin.git");
	clone = join(parent, "widget");
	seed = join(parent, "seed");
	await git(parent, "init", "--bare", "-b", "main", origin);
	await git(parent, "clone", origin, seed);
	await git(seed, "commit", "--allow-empty", "-m", "first");
	await git(seed, "push", "origin", "HEAD:main");
	await git(parent, "clone", origin, clone);
});

afterEach(async () => {
	await rm(parent, { recursive: true, force: true });
});

describe("launches at once in one clone", () => {
	it("all get their new branch from what origin has now, with one fetch", async () => {
		const head = await originMoves();
		const { command: at, ran } = watched();
		const paths = await Promise.all(
			["one", "two", "three", "four"].map((branch) =>
				ensureWorktree(at, clone, NEW_BRANCH, branch),
			),
		);
		expect(new Set(paths).size).toBe(4);
		for (const path of paths)
			expect(await git(path, "rev-parse", "HEAD")).toBe(head);
		expect(count(ran, "fetch")).toBe(1);
		expect(count(ran, "remote show")).toBe(1);
	});

	it("share the fetch from any checkout of the clone", async () => {
		const linked = join(parent, "linked");
		await git(clone, "worktree", "add", "-b", "linked", linked);
		await originMoves();
		const { command: at, ran } = watched();
		expect(
			await Promise.all([
				fetchOriginFirst(at, clone),
				fetchOriginFirst(at, linked),
			]),
		).toEqual(["fetched", "fetched"]);
		expect(count(ran, "fetch")).toBe(1);
	});

	it("make one worktree for one branch", async () => {
		const { command: at, ran } = watched();
		const paths = await Promise.all(
			[1, 2, 3].map(() => ensureWorktree(at, clone, NEW_BRANCH, "same")),
		);
		expect(new Set(paths)).toEqual(new Set([join(parent, "widget_same")]));
		expect(count(ran, "worktree add")).toBe(1);
	});

	it("each keep the upstream of a branch picked from the remote", async () => {
		const branches = ["r1", "r2", "r3", "r4", "r5", "r6"];
		await originMoves(...branches);
		await git(clone, "fetch", "origin");
		await Promise.all(
			branches.map((branch) =>
				ensureWorktree(command, clone, { kind: "branch" }, branch),
			),
		);
		for (const branch of branches)
			expect(
				await git(clone, "rev-parse", "--abbrev-ref", `${branch}@{upstream}`),
			).toBe(`origin/${branch}`);
	});

	it("are each told why the shared fetch failed, and go on where that was allowed", async () => {
		await rm(origin, { recursive: true, force: true });
		const { command: at, ran } = watched();
		const outcomes = await Promise.allSettled([
			ensureWorktree(at, clone, NEW_BRANCH, "one"),
			ensureWorktree(at, clone, NEW_BRANCH, "two"),
			ensureWorktree(at, clone, NEW_BRANCH, "three", { allowStaleBase: true }),
		]);
		expect(count(ran, "fetch")).toBe(1);
		for (const outcome of outcomes.slice(0, 2)) {
			expect(outcome.status).toBe("rejected");
			const reason = (outcome as PromiseRejectedResult).reason as NamedFailure;
			expect(reason.wire.code).toBe("git_fetch_failed");
			expect(reason.wire.summary).toContain("fetch --quiet -- origin");
		}
		expect(outcomes[2]).toMatchObject({
			status: "fulfilled",
			value: join(parent, "widget_three"),
		});
	});

	it("do not wait for a fetch when the branch has its worktree already", async () => {
		const there = await ensureWorktree(command, clone, NEW_BRANCH, "there");
		let open = (): void => undefined;
		const opened = new Promise<void>((resolve) => {
			open = resolve;
		});
		let fetching = (): void => undefined;
		const begun = new Promise<void>((resolve) => {
			fetching = resolve;
		});
		const { command: at } = watched((args) => {
			if (args[0] !== "fetch") return undefined;
			fetching();
			return opened;
		});
		const slow = fetchOriginFirst(at, clone);
		await begun;
		expect(await ensureWorktree(command, clone, NEW_BRANCH, "there")).toBe(
			there,
		);
		open();
		await slow;
	});

	it("check out a branch somebody pushed since the last fetch, not a new one of its name", async () => {
		await git(seed, "switch", "-c", "pushed");
		await git(seed, "commit", "--allow-empty", "-m", "theirs");
		await git(seed, "push", "origin", "pushed");
		const path = await ensureWorktree(command, clone, NEW_BRANCH, "pushed");
		expect(await git(path, "rev-parse", "HEAD")).toBe(
			await git(seed, "rev-parse", "pushed"),
		);
	});
});

describe("a git outside DevHub writing the same clone", () => {
	/** Lock `file` of the clone's git directory, as another git does. */
	async function hold(file: string): Promise<string> {
		const lock = join(clone, ".git", file);
		await mkdir(join(lock, ".."), { recursive: true });
		await writeFile(lock, "");
		return lock;
	}

	/** Lets go of `lock` once DevHub, refused, has seen it there. */
	const letGoOnceSeen = (lock: string) =>
		watched(undefined, async (path) => {
			if (path === lock) await rm(lock, { force: true });
		});

	it("is waited for: the fetch goes on once its lock is gone", async () => {
		const head = await originMoves();
		const lock = await hold("refs/remotes/origin/main.lock");
		const { command: at, ran } = letGoOnceSeen(lock);
		expect(await fetchOriginFirst(at, clone)).toBe("fetched");
		expect(await git(clone, "rev-parse", "origin/main")).toBe(head);
		expect(count(ran, "fetch")).toBe(2);
	});

	it("leaves no branch without its upstream when it held the config", async () => {
		await originMoves("topic", "rooted");
		await git(clone, "fetch", "origin");
		const picked = letGoOnceSeen(await hold("config.lock"));
		await ensureWorktree(picked.command, clone, { kind: "branch" }, "topic");
		expect(count(picked.ran, "worktree add")).toBe(2);
		expect(await git(clone, "rev-parse", "--abbrev-ref", "topic@{u}")).toBe(
			"origin/topic",
		);

		const rooted = letGoOnceSeen(await hold("config.lock"));
		await switchRootBranch(
			rooted.command,
			clone,
			{ kind: "issue", number: 1 },
			"rooted",
		);
		expect(count(rooted.ran, "switch")).toBe(2);
		expect(await git(clone, "branch", "--show-current")).toBe("rooted");
		expect(await git(clone, "rev-parse", "--abbrev-ref", "rooted@{u}")).toBe(
			"origin/rooted",
		);
	});

	it("is run past when it updated the ref first, in either git's words", async () => {
		const [was, is] = ["a".repeat(40), "b".repeat(40)];
		for (const words of [
			`error: cannot lock ref 'refs/remotes/origin/main': is at ${is} but expected ${was}\n`,
			"error: fetching ref refs/remotes/origin/main failed: incorrect old value provided\n",
		]) {
			let first = true;
			const { command: at, ran } = watched((args) => {
				if (args[0] !== "fetch" || !first) return undefined;
				first = false;
				return Promise.resolve(refusal(words));
			});
			expect(await fetchOriginFirst(at, clone)).toBe("fetched");
			expect(count(ran, "fetch")).toBe(2);
		}
	});

	it("is not what refuses in the same words twice: that is said, not repeated", async () => {
		const { command: at, ran } = watched((args) =>
			args[0] === "fetch"
				? Promise.resolve(
						refusal(
							"error: fetching ref refs/remotes/origin/Topic failed: incorrect old value provided\n",
						),
					)
				: undefined,
		);
		await expect(fetchOriginFirst(at, clone)).rejects.toThrow(
			/origin\/Topic failed: incorrect old value provided。.*大文字と小文字だけが違う/u,
		);
		expect(count(ran, "fetch")).toBe(2);
	});

	/** A fetch the lock refuses for good, waited for only a moment. */
	const refusedBy = (checkouts: readonly string[]) =>
		pastOutsiders(
			() => runGit(command, ["fetch", "--quiet", "origin"], { cwd: clone }),
			{
				runtime: command.runtime,
				checkouts: () => Promise.resolve(checkouts),
				waitMs: 300,
			},
		).then(
			() => "",
			(failure: unknown) => (failure as NamedFailure).wire.summary,
		);

	it("that died is refused after a bounded wait: the file, whose, what to do, and the file kept", async () => {
		await originMoves();
		const lock = await hold("refs/remotes/origin/main.lock");
		const said = await refusedBy([clone]);
		expect(said).toContain(`ロック ${lock} が外れませんでした`);
		expect(said).toContain("作った git はこのマシンではもう動いていません");
		expect(said).toContain(`rm '${lock}'`);
		expect(said).toContain(`(local: git fetch --quiet origin in ${clone}`);
		expect((await stat(lock)).isFile()).toBe(true);
	});

	it("that is still running is named, with where it runs", async () => {
		await originMoves();
		// Waits on its stdin, in the clone, since before the lock.
		const other = spawn("git", ["cat-file", "--batch"], {
			cwd: clone,
			stdio: ["pipe", "pipe", "ignore"],
		});
		try {
			await new Promise((resolve) => other.once("spawn", resolve));
			await hold("refs/remotes/origin/main.lock");
			const said = await refusedBy([clone]);
			expect(said).toContain(
				`git cat-file（pid ${String(other.pid)}、${clone}、`,
			);
			expect(said).not.toContain("rm '");
			// Of another repository: not this lock's.
			expect(await refusedBy([join(parent, "elsewhere")])).toContain("rm '");
		} finally {
			other.kill();
		}
	});
});

describe("what git's refusal says about who was in the way", () => {
	const read = (stderr: string) => contentionIn({ stderr, cwd: "/repo" });

	it("is a lock, by its whole path", () => {
		expect(
			read(
				"error: cannot lock ref 'refs/remotes/origin/main': Unable to create '/repo/.git/refs/remotes/origin/main.lock': File exists.\n\nAnother git process seems to be running in this repository, e.g.\nremove the file manually to continue.\n",
			),
		).toEqual({
			kind: "held",
			lock: "/repo/.git/refs/remotes/origin/main.lock",
		});
		expect(
			read(
				"Preparing worktree (new branch 'topic')\nerror: could not lock config file .git/config: File exists\nerror: unable to write upstream branch configuration\n",
			),
		).toEqual({ kind: "held", lock: "/repo/.git/config.lock" });
	});

	it("is nobody for a lock that cannot be made, or any other refusal", () => {
		expect(
			read(
				"fatal: Unable to create '/repo/.git/index.lock': Permission denied\n",
			),
		).toBeUndefined();
		expect(read("fatal: Could not read from remote repository.\n")).toBe(
			undefined,
		);
	});

	it("is a worktree somebody was making", () => {
		expect(
			read(
				"fatal: bad object worktrees/slow/HEAD\nerror: /origin.git did not send all necessary objects\n",
			),
		).toEqual({
			kind: "moved",
			line: "fatal: bad object worktrees/slow/HEAD",
		});
	});

	it("is kept on the failure, whose sentence is git's last line", async () => {
		const failure = await runGit(command, ["rev-parse", "--verify", "none"], {
			cwd: clone,
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(GitRefusal);
		expect((failure as GitRefusal).said.stderr).toContain("Needed a single");
	});
});

describe("the gits that may hold a lock", () => {
	it("are those older than it, in a checkout of the repository, never by their arguments", () => {
		const output = [
			"90",
			"11\t02:00\t/src/widget\t/usr/bin/git -c a.b=c -C /src/widget fetch https://x:token@example.com/a",
			"12\t1-02:03:04\t/src/widget_1/sub\tgit gc --auto",
			"13\t00:30\t/src/widget\tgit status --porcelain",
			"14\t10:00\t/src/widgets\tgit log",
			"",
		].join("\n");
		expect(readHolders(output, ["/src/widget", "/src/widget_1"])).toEqual({
			age: 90,
			holders: [
				{ pid: 11, seconds: 120, folder: "/src/widget", command: "git fetch" },
				{
					pid: 12,
					seconds: 93_784,
					folder: "/src/widget_1/sub",
					command: "git gc",
				},
			],
		});
	});
});
