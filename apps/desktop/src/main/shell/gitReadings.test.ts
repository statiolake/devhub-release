/**
 * What git says of a repository, against real ones: the answers are git's, and
 * a mock of it would only prove that this file agrees with itself.
 */

import { aMachine, anExecResult } from "../runtime/runtime.testKit.js";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/failure.js";
import type { ExecRequest, ExecResult } from "../runtime/runtime.js";
import { PortFailure } from "../terminal/ports.js";
import { ensureWorktree, unlockWorktree } from "./gitCheckouts.js";
import {
	commonDirectory,
	listWorktrees,
	ORCHESTRATOR_LOCK_REASON,
	parseWorktrees,
	readAhead,
	readBranch,
	readCheckout,
	readRepository,
	readChanges,
	readCommit,
	readGitChanges,
	readIndexed,
	readDirty,
} from "./gitReadings.js";
import { runGit, type GitCommand, gitIn } from "./git.js";
import {
	command,
	parent,
	repository,
	eachWithARepository,
} from "./gitRepository.testKit.js";

eachWithARepository();

/** The work a worktree is made for: Issue #128. */
const ISSUE_128 = { kind: "issue", number: 128 } as const;

describe("what is not committed, and where a name is", () => {
	it("tells an untracked file also where the person's git leaves them out", async () => {
		await runGit(command, ["config", "status.showUntrackedFiles", "no"], {
			cwd: repository,
		});
		await writeFile(join(repository, "kept.txt"), "work\n");
		expect(await readDirty(gitIn(command, repository))).toBe(true);
	});

	it("is a line for each change, an untracked file's too, and none in a clean checkout", async () => {
		expect(await readChanges(gitIn(command, repository))).toEqual([]);
		await writeFile(join(repository, "README"), "changed\n");
		await writeFile(join(repository, "new"), "");
		expect(await readChanges(gitIn(command, repository))).toEqual([
			{ said: " M README", path: "README" },
			{ said: "?? new", path: "new" },
		]);
		await expect(readChanges(gitIn(command, parent))).rejects.toThrow();
	});

	it("is the whole commit of a branch or HEAD, and nothing for a name there is none of", async () => {
		const head = (
			await runGit(command, ["rev-parse", "HEAD"], { cwd: repository })
		).trim();
		const at = (name: string) =>
			readCommit(gitIn(command, repository), name, 10_000);
		expect(await at("HEAD")).toBe(head);
		expect(await at("main")).toBe(head);
		expect(await at("no-such-branch")).toBeUndefined();
	});

	it("is the whole commit of a repository whose ids are SHA-256, too", async () => {
		const longer = join(parent, "sha256");
		const git = (...args: string[]) => runGit(command, args, { cwd: longer });
		await mkdir(longer);
		await git("init", "--object-format=sha256");
		await git("commit", "--allow-empty", "-m", "first");
		const head = (await git("rev-parse", "HEAD")).trim();
		expect(head).toHaveLength(64);
		expect(await readCommit(gitIn(command, longer), "HEAD")).toBe(head);
	});
});

describe("what is changed, file by file", () => {
	const git = (...args: string[]) => runGit(command, args, { cwd: repository });
	const states = async (directory = repository) =>
		(await readGitChanges(gitIn(command, directory)))?.files.map(
			({ path, state }) => `${state} ${path}`,
		);

	it("says each file's state, names with spaces whole, an untracked folder once", async () => {
		expect(await states()).toEqual([]);
		await writeFile(join(repository, "gone"), "");
		await writeFile(join(repository, "old name"), "one\ntwo\nthree\n");
		await git("add", ".");
		await git("commit", "-m", "second");
		await git("mv", "old name", "new name");
		await git("rm", "gone");
		await writeFile(join(repository, "README"), "changed\n");
		await writeFile(join(repository, "staged"), "new\n");
		await git("add", "staged");
		await mkdir(join(repository, "deep"));
		await writeFile(join(repository, "deep", "a b"), "");
		expect(await states()).toEqual([
			"changed README",
			"deleted gone",
			"renamed new name",
			"added staged",
			"untracked deep",
		]);
	});

	it("says a merge's conflict, and gives no text to compare such a file with", async () => {
		await git("switch", "-c", "other");
		await writeFile(join(repository, "README"), "theirs\n");
		await git("commit", "-am", "theirs");
		await git("switch", "main");
		await writeFile(join(repository, "README"), "ours\n");
		await git("commit", "-am", "ours");
		await git("merge", "other").catch(() => undefined);
		expect(await states()).toEqual(["conflict README"]);
		expect(
			await readIndexed(gitIn(command, repository), join(repository, "README")),
		).toBeUndefined();
	});

	it("knows the root by the folder's own spelling, from a folder in it, and nothing outside a repository", async () => {
		await mkdir(join(repository, "packages", "app"), { recursive: true });
		const link = join(parent, "link");
		await symlink(repository, link);
		const from = async (directory: string) =>
			(await readGitChanges(gitIn(command, directory)))?.top;
		expect(await from(repository)).toBe(repository);
		expect(await from(join(link, "packages", "app"))).toBe(link);
		expect(await readGitChanges(gitIn(command, parent))).toBeUndefined();
	});

	it("reads a file as the index has it, and not again when that is the one known", async () => {
		await writeFile(join(repository, "README"), "changed\n");
		const path = join(repository, "README");
		const read = await readIndexed(gitIn(command, repository), path);
		expect(read?.bytes?.toString()).toBe("widget\n");
		expect(
			await readIndexed(gitIn(command, repository), path, read?.blob),
		).toEqual({
			blob: read?.blob,
		});
		await writeFile(join(repository, "new"), "");
		expect(
			await readIndexed(gitIn(command, repository), join(repository, "new")),
		).toBeUndefined();
	});
});

describe("reading a repository", () => {
	it("answers with the main worktree and the branch checked out", async () => {
		const facts = await readRepository(command, repository);
		expect(facts?.mainWorktree).toBe(repository);
		expect(facts?.branch).toBe("main");
	});

	it("names a branch by its own name where a tag has it too", async () => {
		await runGit(command, ["tag", "v1"], { cwd: repository });
		await runGit(command, ["switch", "-c", "v1"], { cwd: repository });
		// The two clocks of the Sidebar read the one branch: named two ways it
		// would look switched at every look.
		expect((await readRepository(command, repository))?.branch).toBe("v1");
		expect(await readBranch(command, repository)).toBe("v1");
	});

	it("says nothing at all about a plain folder", async () => {
		// Most of DevHub works on folders, so this is an ordinary answer and not a
		// failure — but only for *this* reason. Any other way git can fail still
		// throws, because a broken repository is not a boring fact.
		const plain = join(parent, "plain");
		await mkdir(plain);
		expect(await readRepository(command, plain)).toBeUndefined();
	});

	it("normalises the remote so an HTTPS and an SSH clone compare equal", async () => {
		await runGit(
			command,
			["remote", "add", "origin", "git@github.com:Example/Widget.git"],
			{ cwd: repository },
		);
		expect((await readRepository(command, repository))?.remote).toBe(
			"github.com/example/widget",
		);
	});
});

describe("a git older than DevHub needs", () => {
	it("is refused for where a clone is, saying what to do, and for its main checkout alike", async () => {
		const git = join(parent, "old-git");
		// What a git before 2.31 answers to an option it does not know.
		await writeFile(
			git,
			"#!/bin/sh\nprintf '%s\\n' --path-format=absolute '' .git .git false\n",
		);
		await chmod(git, 0o755);
		const old = { ...command, git };
		await expect(commonDirectory(gitIn(old, repository))).rejects.toThrow(
			/Git を 2\.31 以降に更新してください/,
		);
		expect(await readCheckout(gitIn(old, repository))).toMatchObject({
			kind: "unknown",
			reason: expect.stringContaining("git 2.31 or newer") as string,
		});
	});
});

describe("git worktree list", () => {
	it("is read as a record per worktree, detached ones included", () => {
		expect(
			parseWorktrees(
				[
					"worktree /projects/widget",
					"HEAD abc",
					"branch refs/heads/main",
					"",
					"worktree /projects/widget_detached",
					"HEAD def",
					"detached",
					"",
				].join("\n"),
			),
		).toEqual([
			{
				path: "/projects/widget",
				branch: "main",
				unborn: false,
				lock: undefined,
			},
			{
				path: "/projects/widget_detached",
				branch: undefined,
				unborn: false,
				lock: undefined,
			},
		]);
	});

	it("reads the all-zero head of a checkout with no commits as unborn", () => {
		// What git prints for a clone of an empty repository: the branch is
		// named and checked out, and there is no commit under it.
		expect(
			parseWorktrees(
				[
					"worktree /projects/fresh",
					`HEAD ${"0".repeat(40)}`,
					"branch refs/heads/main",
					"",
				].join("\n"),
			),
		).toEqual([
			{
				path: "/projects/fresh",
				branch: "main",
				unborn: true,
				lock: undefined,
			},
		]);
	});
});

describe("the name a branch has on the remote", () => {
	/** A bare repository to push to, added under a name. */
	async function addRemote(name: string): Promise<string> {
		const path = join(parent, `${name.replace(/\//gu, "_")}.git`);
		await runGit(command, ["init", "--bare", "-b", "main", path]);
		await runGit(command, ["remote", "add", name, path], { cwd: repository });
		return path;
	}

	it("is the push destination when the branch has one", async () => {
		await addRemote("origin");
		await runGit(command, ["push", "-u", "origin", "main"], {
			cwd: repository,
		});
		expect((await readRepository(command, repository))?.pushBranch).toBe(
			"main",
		);
	});

	it("is the upstream when `push.default=simple` refuses to answer", async () => {
		// The default `push.default` declines to push a branch whose remote name
		// differs from its local one, so `%(push)` is empty for exactly the
		// branches whose remote name has to be looked up. The upstream still says
		// it.
		await addRemote("origin");
		await runGit(command, ["config", "push.default", "simple"], {
			cwd: repository,
		});
		await runGit(command, ["push", "origin", "main:release-2"], {
			cwd: repository,
		});
		await runGit(command, ["checkout", "-b", "foo/baz"], { cwd: repository });
		await runGit(
			command,
			["branch", "--set-upstream-to=origin/release-2", "foo/baz"],
			{ cwd: repository },
		);
		expect((await readRepository(command, repository))?.pushBranch).toBe(
			"release-2",
		);
	});

	it("is the push destination and not the upstream in a fork", async () => {
		// A fork tracks `upstream/main` and pushes to `origin/<branch>`. Reading
		// the upstream first would answer `main` here — somebody else's trunk —
		// for every branch in every fork.
		await addRemote("origin");
		const source = await addRemote("upstream");
		await runGit(command, ["push", "upstream", "main"], { cwd: repository });
		await runGit(command, ["fetch", "upstream"], { cwd: repository });
		await runGit(command, ["checkout", "-b", "feature/128-tidy"], {
			cwd: repository,
		});
		await runGit(
			command,
			["branch", "--set-upstream-to=upstream/main", "feature/128-tidy"],
			{ cwd: repository },
		);
		await runGit(command, ["config", "push.default", "current"], {
			cwd: repository,
		});
		await runGit(
			command,
			["config", "branch.feature/128-tidy.pushRemote", "origin"],
			{ cwd: repository },
		);
		expect(source).toContain("upstream");
		expect((await readRepository(command, repository))?.pushBranch).toBe(
			"feature/128-tidy",
		);
	});

	it("keeps the whole branch name when the remote's own name has a slash", async () => {
		// `refs/remotes/my/fork/release-2` has one more leading component than
		// `refs/remotes/origin/release-2`, so a fixed strip count answers
		// `fork/release-2` — a branch nobody has.
		await addRemote("my/fork");
		await runGit(command, ["push", "my/fork", "main:release-2"], {
			cwd: repository,
		});
		await runGit(command, ["checkout", "-b", "local-name"], {
			cwd: repository,
		});
		await runGit(
			command,
			["branch", "--set-upstream-to=my/fork/release-2", "local-name"],
			{ cwd: repository },
		);
		// Pushed there, so it is the push destination that answers: an upstream
		// on a remote other than `origin` is not taken on its own.
		await runGit(command, ["config", "push.default", "upstream"], {
			cwd: repository,
		});
		expect((await readRepository(command, repository))?.pushBranch).toBe(
			"release-2",
		);
	});

	it("is not the trunk a new worktree's branch was started from", async () => {
		// `git worktree add -b feature/… origin/main` makes the new branch track
		// `origin/main` (git's default `branch.autoSetupMerge`). Under
		// `push.default=simple` `%(push)` is then empty, and taking the upstream
		// in its place answered `main` for every such branch — so the row
		// showed whatever pull request had ever been opened from `main`.
		await addRemote("origin");
		await runGit(command, ["push", "-u", "origin", "main"], {
			cwd: repository,
		});
		await runGit(command, ["remote", "set-head", "origin", "main"], {
			cwd: repository,
		});
		await runGit(command, ["config", "push.default", "simple"], {
			cwd: repository,
		});
		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		expect((await readRepository(command, path))?.branch).toBe(
			"feature/128-tidy",
		);
		expect((await readRepository(command, path))?.pushBranch).toBeUndefined();
	});

	it("is not the trunk a branch made by hand was started from", async () => {
		await addRemote("origin");
		await runGit(command, ["push", "-u", "origin", "main"], {
			cwd: repository,
		});
		await runGit(command, ["remote", "set-head", "origin", "main"], {
			cwd: repository,
		});
		await runGit(command, ["config", "push.default", "simple"], {
			cwd: repository,
		});
		await runGit(command, ["switch", "--track", "-c", "fix/9", "origin/main"], {
			cwd: repository,
		});
		expect(
			(await readRepository(command, repository))?.pushBranch,
		).toBeUndefined();
	});

	it("is not a branch of a remote other than the one the branch is pushed to", async () => {
		// A fork's branch tracking `upstream/main` with no push remote set:
		// `main` there is somebody else's trunk, not this branch's head.
		await addRemote("origin");
		await addRemote("upstream");
		await runGit(command, ["push", "upstream", "main"], { cwd: repository });
		await runGit(command, ["fetch", "upstream"], { cwd: repository });
		await runGit(command, ["config", "push.default", "simple"], {
			cwd: repository,
		});
		await runGit(command, ["checkout", "-b", "feature/128-tidy"], {
			cwd: repository,
		});
		await runGit(
			command,
			["branch", "--set-upstream-to=upstream/main", "feature/128-tidy"],
			{ cwd: repository },
		);
		expect(
			(await readRepository(command, repository))?.pushBranch,
		).toBeUndefined();
	});

	it("is not another Issue's branch that a new branch was started from", async () => {
		// `feature/130-…` made from `origin/feature/128-…` tracks it and sits at
		// the same commit; taking the upstream answered `feature/128-…`, and the
		// row showed #128's pull request as #130's own.
		await addRemote("origin");
		await runGit(command, ["push", "origin", "main:feature/128-tidy"], {
			cwd: repository,
		});
		await runGit(command, ["fetch", "origin"], { cwd: repository });
		await runGit(command, ["config", "push.default", "simple"], {
			cwd: repository,
		});
		await runGit(
			command,
			[
				"switch",
				"--track",
				"-c",
				"feature/130-other",
				"origin/feature/128-tidy",
			],
			{ cwd: repository },
		);
		expect(
			(await readRepository(command, repository))?.pushBranch,
		).toBeUndefined();
	});

	it("is not another Issue's branch even when `%(push)` names it", async () => {
		// `push.default=upstream` answers `%(push)` with the upstream, so the
		// same mistake came through the first door as well.
		await addRemote("origin");
		await runGit(command, ["push", "origin", "main:feature/128-tidy"], {
			cwd: repository,
		});
		await runGit(command, ["fetch", "origin"], { cwd: repository });
		await runGit(command, ["config", "push.default", "upstream"], {
			cwd: repository,
		});
		await runGit(
			command,
			[
				"switch",
				"--track",
				"-c",
				"feature/130-other",
				"origin/feature/128-tidy",
			],
			{ cwd: repository },
		);
		expect(
			(await readRepository(command, repository))?.pushBranch,
		).toBeUndefined();
	});

	it("is nothing at all when the branch has neither", async () => {
		expect(
			(await readRepository(command, repository))?.pushBranch,
		).toBeUndefined();
	});
});

/**
 * "Not a repository" and "nothing to compare" are quiet answers; git that
 * cannot run in the repository is a failure, and is never read as one of
 * them (`ask`).
 */
describe("a quiet answer is not a swallowed failure", () => {
	const broken: GitCommand = { ...command, git: "/nonexistent/git" };

	async function cloneWithOrigin(): Promise<string> {
		const clone = join(parent, "clone");
		await runGit(command, ["clone", "-q", repository, clone]);
		return clone;
	}

	it("counts what is ahead of the upstream, and is level at 0", async () => {
		const clone = await cloneWithOrigin();
		expect(await readAhead(command, clone, "main")).toBe(0);
		await runGit(command, ["commit", "--allow-empty", "-m", "two"], {
			cwd: clone,
		});
		expect(await readAhead(command, clone, "main")).toBe(1);
	});

	it("answers nothing for no upstream, a gone upstream, a detached HEAD and a plain folder", async () => {
		expect(await readAhead(command, repository, "main")).toBeUndefined();
		const clone = await cloneWithOrigin();
		// The upstream's branch deleted with its pull request: tracked, not there.
		await runGit(command, ["update-ref", "-d", "refs/remotes/origin/main"], {
			cwd: clone,
		});
		expect(await readAhead(command, clone, "main")).toBeUndefined();
		expect(await readAhead(command, repository, "HEAD")).toBeUndefined();
		expect(await readAhead(command, repository, undefined)).toBeUndefined();
		// A branch with no commit yet lists nothing.
		expect(await readAhead(command, repository, "unborn")).toBeUndefined();
		const plain = join(parent, "plain");
		await mkdir(plain);
		expect(await readAhead(command, plain, "main")).toBeUndefined();
	});

	it("throws when git cannot run, instead of reading it as no upstream", async () => {
		await expect(readAhead(broken, repository, "main")).rejects.toThrow();
		await expect(readRepository(broken, repository)).rejects.toThrow();
	});

	it("reads a repository with no remotes and no origin HEAD as having none", async () => {
		const facts = await readRepository(command, repository);
		expect(facts?.remote).toBeUndefined();
		expect(facts?.defaultBranch).toBeUndefined();
		const clone = await readRepository(command, await cloneWithOrigin());
		expect(clone?.defaultBranch).toBe("main");
	});

	it("throws for a repository git refuses to read, not 'no origin'", async () => {
		await writeFile(join(repository, ".git", "config"), "[core\nbroken");
		await expect(readRepository(command, repository)).rejects.toThrow(
			NamedFailure,
		);
	});

	it("unlocks DevHub's own lock alone, and leaves an unlocked or missing worktree as it is", async () => {
		const other = join(parent, "other");
		await runGit(command, ["worktree", "add", "-q", "-b", "other", other], {
			cwd: repository,
		});
		const lockOf = async () =>
			(await listWorktrees(gitIn(command, repository))).find(
				(one) => one.path === other,
			)?.lock;
		const lock = (...reason: string[]) =>
			runGit(command, ["worktree", "lock", ...reason, other], {
				cwd: repository,
			});
		expect(
			await unlockWorktree(gitIn(command, repository), other),
		).toBeUndefined();
		await lock("--reason", ORCHESTRATOR_LOCK_REASON);
		expect(await lockOf()).toBe(ORCHESTRATOR_LOCK_REASON);
		expect(await unlockWorktree(gitIn(command, repository), other)).toBe(
			ORCHESTRATOR_LOCK_REASON,
		);
		expect(await lockOf()).toBeUndefined();
		// Somebody else's says that it is to stay, with a reason or without.
		for (const reason of ["on a disk that is not always there", ""]) {
			await lock(...(reason === "" ? [] : ["--reason", reason]));
			await expect(
				unlockWorktree(gitIn(command, repository), other),
			).rejects.toMatchObject({
				wire: { summary: expect.stringContaining("worktree unlock") },
			});
			expect(await lockOf()).toBe(reason);
			await runGit(command, ["worktree", "unlock", other], {
				cwd: repository,
			});
		}
		expect(
			await unlockWorktree(
				gitIn(command, repository),
				join(parent, "never-made"),
			),
		).toBeUndefined();
		await expect(
			unlockWorktree(gitIn(broken, repository), other),
		).rejects.toThrow();
	});
});

/** What git answers `CHECKOUT_ARGUMENTS` in a clone's main checkout on a host. */
const IN_MAIN = "\n/home/u/src/app/.git\n/home/u/src/app/.git\nfalse\n";

describe("a clone's main checkout, as git says", () => {
	/** A host whose git answers through `answer`, keeping what it was asked. */
	function host(
		answer: (request: ExecRequest) => ExecResult | Promise<ExecResult>,
	): { command: GitCommand; seen: ExecRequest[] } {
		const seen: ExecRequest[] = [];
		const runtime = aMachine({
			id: "ssh:loaded-host",
			names: { host: "loaded-host" },
			environment: () => Promise.resolve({ HOME: "/home/u" }),
			exec: async (request: ExecRequest) => {
				seen.push(request);
				return answer(request);
			},
		});
		return { command: { runtime, git: "/usr/bin/git" }, seen };
	}
	const said = (code: number, stdout: string, stderr = ""): ExecResult =>
		anExecResult({
			code,
			stdout: stdout,
			stderr: Buffer.from(stderr),
		});

	it("is the clone itself, with its worktrees beside it", async () => {
		await runGit(
			command,
			["remote", "add", "origin", "git@github.com:o/widget.git"],
			{ cwd: repository },
		);
		const worktree = join(parent, "widget_b");
		await runGit(command, ["worktree", "add", "-b", "b", worktree], {
			cwd: repository,
		});
		expect(await readCheckout(gitIn(command, repository))).toEqual({
			kind: "main",
		});
		expect(await readCheckout(gitIn(command, worktree))).toEqual({
			kind: "not",
			why: "worktree",
		});
		const sub = join(repository, "sub");
		await mkdir(sub);
		expect(await readCheckout(gitIn(command, sub))).toEqual({
			kind: "not",
			why: "subfolder",
		});
	});

	it("is not a repository with no origin, nor a plain folder", async () => {
		expect(await readCheckout(gitIn(command, repository))).toEqual({
			kind: "not",
			why: "no-origin",
		});
		const plain = join(parent, "plain");
		await mkdir(plain);
		expect(await readCheckout(gitIn(command, plain))).toEqual({
			kind: "not",
			why: "no-repository",
		});
	});

	it("is asked of the host's git, in the folder there", async () => {
		const { command: there, seen } = host((request) =>
			request.argv[1] === "remote" ? said(0, "origin\n") : said(0, IN_MAIN),
		);
		expect(await readCheckout(gitIn(there, "/home/u/src/app"))).toEqual({
			kind: "main",
		});
		expect(seen.map((one) => [one.argv[0], one.argv[1], one.cwd])).toEqual([
			["/usr/bin/git", "rev-parse", "/home/u/src/app"],
			["/usr/bin/git", "remote", "/home/u/src/app"],
		]);
	});

	it("could not tell, with the reason, when git timed out: never 'no repository'", async () => {
		const { command: there } = host(() => {
			throw new PortFailure("timed_out");
		});
		const answer = await readCheckout(gitIn(there, "/home/u/src/app"));
		expect(answer.kind).toBe("unknown");
		expect(answer.kind === "unknown" && answer.reason).toMatch(
			/git rev-parse が 30 秒以内に応答しませんでした。 \(ssh:loaded-host: \/usr\/bin\/git rev-parse .* in \/home\/u\/src\/app\)/u,
		);
	});

	it("could not tell, with ssh's own words, when the connection failed", async () => {
		const { command: there } = host(() =>
			said(
				255,
				"",
				"ssh: connect to host loaded-host port 22: Connection timed out\n",
			),
		);
		expect(await readCheckout(gitIn(there, "/home/u/src/app"))).toEqual({
			kind: "unknown",
			reason: expect.stringContaining(
				"ssh: connect to host loaded-host port 22: Connection timed out",
			),
		});
	});

	it("could not tell when git's remote list failed after the checkout answered", async () => {
		const { command: there } = host((request) =>
			request.argv[1] === "remote"
				? said(128, "", "fatal: unable to read config\n")
				: said(0, IN_MAIN),
		);
		const answer = await readCheckout(gitIn(there, "/home/u/src/app"));
		expect(answer.kind === "unknown" && answer.reason).toMatch(
			/^fatal: unable to read config/u,
		);
	});

	it("is not a repository only on git's own words for it", async () => {
		const { command: there } = host(() =>
			said(
				128,
				"",
				"fatal: not a git repository (or any of the parent directories): .git\n",
			),
		);
		expect(await readCheckout(gitIn(there, "/home/u/plain"))).toEqual({
			kind: "not",
			why: "no-repository",
		});
	});
});
