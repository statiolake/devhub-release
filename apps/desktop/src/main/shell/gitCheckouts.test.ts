/**
 * The git DevHub runs, against a real repository.
 *
 * Worktree creation is the one operation here that cannot be judged by reading
 * it: the rules are `git`'s, the failure modes are the filesystem's, and a mock
 * of either would only prove that this file agrees with itself. So each test
 * makes a repository in a temporary directory and asks for the same things the
 * Issue flow asks for.
 */

import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/failure.js";
import {
	ensureWorktree,
	fetchOriginFirst,
	fetchBranchFrom,
	prepareIssueCheckout,
	switchRootBranch,
	gitSupportsRelativeWorktrees,
	gitVersionAtLeast,
} from "./gitCheckouts.js";
import {
	madeForOrchestrator,
	findBranch,
	remoteForRepository,
	worktreeForBranch,
	readRepository,
} from "./gitReadings.js";
import { runGit, type GitCommand, gitIn } from "./git.js";
import {
	command,
	parent,
	repository,
	TRUSTING,
	eachWithARepository,
	originWith,
} from "./gitRepository.testKit.js";

eachWithARepository();

/** The work most of these make a worktree for: Issue #128. */
const ISSUE_128 = { kind: "issue", number: 128 } as const;
/** A pull request whose branch names no Issue: named by its own number. */
const PULL_REQUEST = { kind: "pull", number: 130 } as const;

describe("the worktree for a branch", () => {
	it("is a sibling of the repository, named for the repository and the Issue", async () => {
		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		expect(path).toBe(join(parent, "widget_128"));
		expect((await stat(path)).isDirectory()).toBe(true);
	});

	it("is the folder the caller names, exactly, whatever the branch or the Issue says (--worktree-name)", async () => {
		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
			{ folderName: "chosen" },
		);
		expect(path).toBe(join(parent, "chosen"));
		await expect(stat(join(parent, "widget_128"))).rejects.toThrow();
		// The branch already in another folder: refused, naming where it is.
		await expect(
			ensureWorktree(
				gitIn(command, repository),
				ISSUE_128,
				"feature/128-tidy",
				{
					folderName: "other",
				},
			),
		).rejects.toThrow(
			/feature\/128-tidy is checked out in the worktree .*chosen, not in .*other\. Pass --worktree-name chosen/u,
		);
		// The folder taken by another branch: refused, never another name.
		await expect(
			ensureWorktree(
				gitIn(command, repository),
				ISSUE_128,
				"feature/128-else",
				{
					folderName: "chosen",
				},
			),
		).rejects.toThrow(
			/chosen はすでに .* ではなく feature\/128-tidy のワークツリー/u,
		);
	});

	it("says it was made for the orchestrator's side only where it was, and never of one found", async () => {
		const theirs = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		expect(await madeForOrchestrator(gitIn(command, repository), theirs)).toBe(
			false,
		);
		// Asked for by the orchestrator's side now: still the person's.
		const found = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
			{ forOrchestrator: true },
		);
		expect(found).toBe(theirs);
		expect(await madeForOrchestrator(gitIn(command, repository), theirs)).toBe(
			false,
		);
		const made = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-other",
			{ folderName: "widget_other", forOrchestrator: true },
		);
		expect(await madeForOrchestrator(gitIn(command, repository), made)).toBe(
			true,
		);
		expect(
			await madeForOrchestrator(gitIn(command, repository), repository),
		).toBe(false);
	});

	it("links to its repository by a relative path when this git can", async () => {
		// A relative link is what lets a dev container that mounts the worktree
		// and the repository side by side read it (`worktreeMount.ts`); an
		// older git gets the plain command, and the absolute link it always had.
		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		const link = (await readFile(join(path, ".git"), "utf8")).trim();
		if (await gitSupportsRelativeWorktrees(command)) {
			expect(link).toBe("gitdir: ../widget/.git/worktrees/widget_128");
		} else {
			expect(link).toBe(`gitdir: ${repository}/.git/worktrees/widget_128`);
		}
	});

	it("reads git's version however a vendor decorates it", () => {
		expect(gitVersionAtLeast("git version 2.48.0", 2, 48)).toBe(true);
		expect(gitVersionAtLeast("git version 3.0.1", 2, 48)).toBe(true);
		expect(gitVersionAtLeast("git version 2.39.5 (Apple Git-154)", 2, 48)).toBe(
			false,
		);
		expect(gitVersionAtLeast("", 2, 48)).toBe(false);
	});

	it("is found where git says the branch is, whatever the folder is called", async () => {
		// A worktree an earlier DevHub named after its branch. The folder the
		// Issue's number would give is not where this work is, and making it
		// would be a second checkout of the same Issue; git's record of which
		// worktree holds which branch is the answer, and takes precedence.
		const earlier = join(parent, "widget_feature_128-wip");
		await runGit(
			command,
			["worktree", "add", "-b", "feature/128-wip", earlier],
			{ cwd: repository },
		);

		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-wip",
		);

		expect(path).toBe(earlier);
		await expect(stat(join(parent, "widget_128"))).rejects.toThrow();
	});

	it("refuses the Issue's folder when it holds a different branch", async () => {
		// The Issue's worktree is still on `feature/128-wip`, and the branch
		// asked for is another. Opening that folder would put the agent on the
		// wrong branch while claiming the right one; which to keep is the
		// person's call, so the refusal names the branch the folder holds.
		await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-wip",
		);
		await expect(
			ensureWorktree(
				gitIn(command, repository),
				ISSUE_128,
				"feature/128-short-name",
			),
		).rejects.toThrow(
			/widget_128 はすでに feature\/128-short-name ではなく feature\/128-wip のワークツリーです/u,
		);
		// And nothing was made on the way.
		expect(
			await worktreeForBranch(
				gitIn(command, repository),
				"feature/128-short-name",
			),
		).toBeUndefined();
	});

	it("checks out a branch that already exists rather than forking a new one", async () => {
		await runGit(command, ["branch", "release"], { cwd: repository });
		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"release",
		);
		const branch = await runGit(
			command,
			["rev-parse", "--abbrev-ref", "HEAD"],
			{
				cwd: path,
			},
		);
		expect(branch.trim()).toBe("release");
	});

	it("switches to the worktree a branch already has", async () => {
		const first = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		const again = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		expect(again).toBe(first);
	});

	it("is made again where its folder was deleted by hand, and not where its disk is away", async () => {
		const made = () =>
			ensureWorktree(gitIn(command, repository), ISSUE_128, "feature/128-tidy");
		const path = await made();
		await rm(path, { recursive: true });
		expect(await made()).toBe(path);
		expect(await readFile(join(path, ".git"), "utf8")).toContain("gitdir:");
		const away = join(parent, "disk", "tree");
		await runGit(command, ["worktree", "add", "-b", "away", away], {
			cwd: repository,
		});
		await rm(join(parent, "disk"), { recursive: true });
		expect(
			await ensureWorktree(gitIn(command, repository), ISSUE_128, "away"),
		).toBe(away);
	});

	it("finds the same place when asked from inside another worktree", async () => {
		// The parent is the *main* worktree's parent, always. Measuring from the
		// current one would nest, and where a branch lives would depend on where
		// the person happened to be standing.
		const first = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		const second = await ensureWorktree(
			gitIn(command, first),
			{ kind: "issue", number: 9 },
			"fix/9-crash",
		);
		expect(second).toBe(join(parent, "widget_9"));
	});

	it("starts a new branch from the remote's default branch, not from HEAD", async () => {
		// Work on an Issue starts where everyone else starts. A worktree made while
		// standing on somebody's half-finished branch would inherit it silently,
		// which is the kind of mistake only review finds.
		const origin = join(parent, "origin.git");
		await runGit(command, ["init", "--bare", "-b", "main", origin]);
		await runGit(command, ["remote", "add", "origin", origin], {
			cwd: repository,
		});
		await runGit(command, ["push", "-u", "origin", "main"], {
			cwd: repository,
		});
		await runGit(command, ["checkout", "-b", "side"], { cwd: repository });
		await writeFile(join(repository, "SIDE"), "side\n");
		await runGit(command, ["add", "SIDE"], { cwd: repository });
		await runGit(command, ["commit", "-m", "side"], { cwd: repository });

		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);

		const made = await runGit(command, ["rev-parse", "HEAD"], { cwd: path });
		const wanted = await runGit(command, ["rev-parse", "origin/main"], {
			cwd: repository,
		});
		expect(made.trim()).toBe(wanted.trim());
	});

	it("starts from the branch checked out when there is no remote at all", async () => {
		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/9-solo",
		);
		const made = await runGit(command, ["rev-parse", "HEAD"], { cwd: path });
		const wanted = await runGit(command, ["rev-parse", "main"], {
			cwd: repository,
		});
		expect(made.trim()).toBe(wanted.trim());
	});

	it("stops rather than branch from a stale copy when the fetch fails", async () => {
		// Every new branch fetches first, and a fetch that fails is not worked
		// around quietly: `origin` on disk may be days old, and starting there is a
		// decision with consequences that belongs to the person.
		await runGit(
			command,
			["remote", "add", "origin", join(parent, "gone.git")],
			{
				cwd: repository,
			},
		);
		await expect(
			ensureWorktree(gitIn(command, repository), ISSUE_128, "feature/128-tidy"),
		).rejects.toThrow(/最新の変更を取得できませんでした/u);
	});

	it("branches from the copy on disk once it has been allowed to", async () => {
		const origin = join(parent, "origin.git");
		await runGit(command, ["init", "--bare", "-b", "main", origin]);
		await runGit(command, ["remote", "add", "origin", origin], {
			cwd: repository,
		});
		await runGit(command, ["push", "-u", "origin", "main"], {
			cwd: repository,
		});
		const wanted = await runGit(command, ["rev-parse", "origin/main"], {
			cwd: repository,
		});
		// The remote goes away; what was fetched from it stays.
		await rm(origin, { recursive: true, force: true });

		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
			{
				allowStaleBase: true,
			},
		);

		const made = await runGit(command, ["rev-parse", "HEAD"], { cwd: path });
		expect(made.trim()).toBe(wanted.trim());
	});

	it("refuses a directory that is in the way and is not a worktree", async () => {
		const occupied = join(parent, "widget_128");
		await mkdir(occupied);
		await expect(
			ensureWorktree(gitIn(command, repository), ISSUE_128, "feature/128-tidy"),
		).rejects.toBeInstanceOf(NamedFailure);
	});

	it("refuses a branch name that is only whitespace", async () => {
		await expect(
			ensureWorktree(gitIn(command, repository), ISSUE_128, "   "),
		).rejects.toThrow(/ブランチ名を入力してください/u);
	});
});

describe("a branch for work with no Issue yet", () => {
	it("is started where it is nowhere, in a folder named for the branch", async () => {
		const path = await ensureWorktree(
			gitIn(command, repository),
			{ kind: "branch", create: true },
			"investigate-api-500s",
		);
		expect(path).toBe(join(parent, "widget_investigate-api-500s"));
		expect(
			(
				await runGit(command, ["rev-parse", "--abbrev-ref", "HEAD"], {
					cwd: path,
				})
			).trim(),
		).toBe("investigate-api-500s");
	});

	it("is checked out, not started again, when it exists already", async () => {
		await runGit(command, ["branch", "investigate-login"], {
			cwd: repository,
		});
		const path = await ensureWorktree(
			gitIn(command, repository),
			{ kind: "branch", create: true },
			"investigate-login",
		);
		expect(path).toBe(join(parent, "widget_investigate-login"));
	});

	it("is refused, when only picked, if it is nowhere", async () => {
		await expect(
			ensureWorktree(
				gitIn(command, repository),
				{ kind: "branch" },
				"investigate-gone",
			),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
	});
});

describe("a branch that already exists somewhere", () => {
	it("is checked out into a worktree rather than started again", async () => {
		// The pull request case: the branch is somebody's work, on origin and not
		// here. A new branch of the same name would be an empty worktree under a
		// name promising that work.
		await originWith("alice/fix-the-crash");
		const wanted = await runGit(command, ["rev-parse", "main"], {
			cwd: repository,
		});

		const path = await ensureWorktree(
			gitIn(command, repository),
			PULL_REQUEST,
			"alice/fix-the-crash",
		);

		expect(
			(
				await runGit(command, ["rev-parse", "--abbrev-ref", "HEAD"], {
					cwd: path,
				})
			).trim(),
		).toBe("alice/fix-the-crash");
		expect(
			(await runGit(command, ["rev-parse", "HEAD"], { cwd: path })).trim(),
		).toBe(wanted.trim());
		// A branch that names no Issue: the pull request's own number.
		expect(path).toBe(join(parent, "widget_130"));
	});

	it("goes in the folder of the Issue its branch is for", async () => {
		// Pull request #130 from `feature/128-short-name` is the work on Issue
		// #128, and reviewing it goes where that Issue's worktree goes.
		await originWith("feature/128-short-name");

		const path = await ensureWorktree(
			gitIn(command, repository),
			PULL_REQUEST,
			"feature/128-short-name",
		);

		expect(path).toBe(join(parent, "widget_128"));
	});

	it("is found on the remote it is actually on, whatever that remote is called", async () => {
		// A pull request from a fork, in a clone that has already added the fork.
		// `origin` does not have the branch and the answer is not "nowhere".
		const fork = join(parent, "fork.git");
		await runGit(command, ["init", "--bare", "-b", "main", fork]);
		await runGit(command, ["remote", "add", "alice", fork], {
			cwd: repository,
		});
		await runGit(command, ["push", "alice", "main:patch-1"], {
			cwd: repository,
		});
		await runGit(command, ["fetch", "alice"], { cwd: repository });

		expect(await findBranch(gitIn(command, repository), "patch-1")).toEqual({
			kind: "remote",
			ref: "refs/remotes/alice/patch-1",
		});
		const path = await ensureWorktree(
			gitIn(command, repository),
			PULL_REQUEST,
			"patch-1",
		);
		expect(
			(
				await runGit(command, ["rev-parse", "--abbrev-ref", "HEAD"], {
					cwd: path,
				})
			).trim(),
		).toBe("patch-1");
	});

	it("is never taken for an option of git's, whatever it is named", async () => {
		const fork = join(parent, "fork.git");
		await runGit(command, ["init", "--bare", "-b", "main", fork]);
		await runGit(command, ["remote", "add", "alice", fork], {
			cwd: repository,
		});
		const ran = join(parent, "ran");
		const name = `--upload-pack=touch\${IFS}${ran}`;
		await runGit(command, ["push", "alice", `main:refs/heads/${name}`], {
			cwd: repository,
		});

		await fetchBranchFrom(gitIn(command, repository), "alice", name);

		expect(existsSync(ran)).toBe(false);
		expect(await findBranch(gitIn(command, repository), name)).toEqual({
			kind: "remote",
			ref: `refs/remotes/alice/${name}`,
		});
		for (const open of [
			() => ensureWorktree(gitIn(command, repository), PULL_REQUEST, name),
			() => switchRootBranch(gitIn(command, repository), PULL_REQUEST, name),
		])
			await expect(open()).rejects.toThrow(/- で始まり/u);
	});

	it("is nowhere at all when it is on a fork this clone has no remote for", async () => {
		// What a fork's pull request looks like from a clone that only has
		// `origin`: the branch exists on GitHub and not here, and DevHub says so
		// rather than inventing an empty branch under the same name.
		await originWith("release");
		expect(
			await findBranch(gitIn(command, repository), "patch-1"),
		).toBeUndefined();
		await expect(
			ensureWorktree(gitIn(command, repository), PULL_REQUEST, "patch-1"),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
	});

	it("says which worktree already has it, so no second one is asked for", async () => {
		// git gives one branch one worktree and refuses a second. The person is
		// offered the folder the work is already in, which is this answer.
		const path = await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		expect(
			await worktreeForBranch(gitIn(command, repository), "feature/128-tidy"),
		).toBe(path);
		// The repository root counts as a checkout like any other.
		expect(await worktreeForBranch(gitIn(command, repository), "main")).toBe(
			repository,
		);
		expect(
			await worktreeForBranch(gitIn(command, repository), "never-made"),
		).toBeUndefined();
	});

	it("names the remote that is one owner's copy of the repository", async () => {
		await runGit(
			command,
			["remote", "add", "alice", "git@github.com:Alice/Widget.git"],
			{ cwd: repository },
		);
		expect(
			await remoteForRepository(gitIn(command, repository), "alice", "widget"),
		).toBe("alice");
		expect(
			await remoteForRepository(gitIn(command, repository), "bob", "widget"),
		).toBeUndefined();
	});
});

/**
 * A repository somebody made on GitHub a minute ago and has not pushed to.
 *
 * `git clone` of one exits zero with a warning, so DevHub has a real checkout
 * on disk with a branch checked out and no commit under it. Every question the
 * open path asks about it is asked here against a real empty clone, because the
 * failure this covers was a command answering a *fatal* where the code expected
 * a value — and a mock of git would have answered whatever the mock's author
 * expected, which is precisely the thing that was wrong.
 */
describe("a clone of an empty repository", () => {
	let empty: string;

	beforeEach(async () => {
		const origin = join(parent, "empty-origin.git");
		await runGit(command, ["init", "--bare", "-q", origin], { cwd: parent });
		empty = join(parent, "empty");
		await runGit(command, ["clone", "--", origin, empty], { cwd: parent });
	});

	it("is asked of the checkout a folder is in, a worktree beside one that has commits", async () => {
		const beside = join(parent, "beside");
		await runGit(command, ["worktree", "add", "--detach", beside], {
			cwd: repository,
		});
		await runGit(command, ["checkout", "--orphan", "fresh"], { cwd: beside });
		const inside = join(beside, "packages");
		await mkdir(inside);
		expect((await readRepository(command, inside))?.unborn).toBe(true);
		expect((await readRepository(command, repository))?.unborn).toBe(false);
	});

	it("is read as a repository, with the branch that has no commits yet", async () => {
		const facts = await readRepository(command, empty);
		expect(facts).toBeDefined();
		expect(facts?.mainWorktree).toBe(empty);
		expect(facts?.unborn).toBe(true);
		// The branch is checked out; it simply has nothing on it. Reporting no
		// branch would be as wrong as refusing to read the repository at all.
		expect(facts?.branch).toBeDefined();
		// Nobody has told this clone what origin's HEAD is, because origin has
		// no HEAD to tell it about. Not knowing is the honest answer.
		expect(facts?.defaultBranch).toBeUndefined();
	});

	it("refuses a worktree, because there is no commit to check one out at", async () => {
		// git's own refusal here names the ref DevHub built rather than the
		// thing the person asked for, so the sentence is written where the
		// reason is known — and it says what would fix it.
		await expect(
			ensureWorktree(gitIn(command, empty), ISSUE_128, "feature/1-start"),
		).rejects.toThrow(/まだコミットが(ない|ありません)/u);
	});

	it("is not mistaken for a folder that is not a repository", async () => {
		const plain = join(parent, "not-a-repository");
		await mkdir(plain, { recursive: true });
		expect(await readRepository(command, plain)).toBeUndefined();
	});
});

/**
 * A clone whose only branch is its default, `master`: the Issue's
 * `feature/3-wip` exists nowhere yet.
 */
async function masterOrigin(): Promise<void> {
	await runGit(command, ["branch", "-m", "main", "master"], {
		cwd: repository,
	});
	const origin = join(parent, "origin.git");
	await runGit(command, ["init", "--bare", "-b", "master", origin]);
	await runGit(command, ["remote", "add", "origin", origin], {
		cwd: repository,
	});
	await runGit(command, ["push", "-u", "origin", "master"], {
		cwd: repository,
	});
	await runGit(command, ["remote", "set-head", "origin", "--auto"], {
		cwd: repository,
	});
}

describe("an Issue's branch that exists nowhere", () => {
	it("is made in a worktree from a `master` default branch", async () => {
		await masterOrigin();
		const path = await ensureWorktree(
			gitIn(command, repository),
			{ kind: "issue", number: 3 },
			"feature/3-wip",
		);
		const made = await runGit(command, ["rev-parse", "HEAD"], { cwd: path });
		const wanted = await runGit(command, ["rev-parse", "origin/master"], {
			cwd: repository,
		});
		expect(made.trim()).toBe(wanted.trim());
	});
});

describe("a default branch that moved from master to main on the remote", () => {
	async function movedToMain(): Promise<void> {
		await masterOrigin();
		const origin = join(parent, "origin.git");
		await runGit(command, ["branch", "main", "master"], { cwd: origin });
		await runGit(command, ["symbolic-ref", "HEAD", "refs/heads/main"], {
			cwd: origin,
		});
		await runGit(command, ["branch", "-D", "master"], { cwd: origin });
		// The clone still says origin/HEAD -> origin/master, which a pruning
		// fetch has taken away: `symbolic-ref` keeps naming it.
		await runGit(command, ["fetch", "--prune", "origin"], { cwd: repository });
	}

	it("starts the Issue's branch from origin/main, not the dangling origin/master", async () => {
		await movedToMain();
		const path = await ensureWorktree(
			gitIn(command, repository),
			{ kind: "issue", number: 3 },
			"feature/3-wip",
		);
		const made = await runGit(command, ["rev-parse", "HEAD"], { cwd: path });
		const wanted = await runGit(command, ["rev-parse", "origin/main"], {
			cwd: repository,
		});
		expect(made.trim()).toBe(wanted.trim());
		const head = await runGit(
			command,
			["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
			{ cwd: repository },
		);
		expect(head.trim()).toBe("origin/main");
	});
});

describe("a merged pull request whose head was deleted (master-only repo)", () => {
	it("is refused rather than invented, in a worktree or the root", async () => {
		await masterOrigin();
		const merged = { kind: "pull", number: 3 } as const;
		await expect(
			ensureWorktree(gitIn(command, repository), merged, "claude/gone"),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
		await expect(
			switchRootBranch(gitIn(command, repository), merged, "claude/gone"),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
	});
});

describe("a branch in the root checkout", () => {
	it("is not switched to over commits no branch has", async () => {
		await runGit(command, ["switch", "--detach"], { cwd: repository });
		await runGit(command, ["commit", "--allow-empty", "-m", "loose"], {
			cwd: repository,
		});
		const head = () =>
			runGit(command, ["rev-parse", "HEAD"], { cwd: repository });
		const before = await head();
		await expect(
			switchRootBranch(gitIn(command, repository), ISSUE_128, "main"),
		).rejects.toMatchObject({
			wire: { summary: expect.stringContaining("branch <ブランチ名>") },
		});
		expect(await head()).toBe(before);
	});

	it("is made from the default branch and switched to, without tracking it", async () => {
		await masterOrigin();
		await runGit(command, ["checkout", "-b", "side"], { cwd: repository });
		await writeFile(join(repository, "SIDE"), "side\n");
		await runGit(command, ["add", "SIDE"], { cwd: repository });
		await runGit(command, ["commit", "-m", "side"], { cwd: repository });

		const path = await switchRootBranch(
			gitIn(command, repository),
			{ kind: "issue", number: 3 },
			"feature/3-wip",
		);

		expect(path).toBe(repository);
		const head = await runGit(command, ["branch", "--show-current"], {
			cwd: repository,
		});
		expect(head.trim()).toBe("feature/3-wip");
		const made = await runGit(command, ["rev-parse", "HEAD"], {
			cwd: repository,
		});
		const wanted = await runGit(command, ["rev-parse", "origin/master"], {
			cwd: repository,
		});
		expect(made.trim()).toBe(wanted.trim());
		await expect(
			runGit(command, ["rev-parse", "--abbrev-ref", "@{u}"], {
				cwd: repository,
			}),
		).rejects.toThrow();
	});

	it("switches to a branch that already exists", async () => {
		await runGit(command, ["branch", "feature/128-tidy"], { cwd: repository });
		await switchRootBranch(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-tidy",
		);
		const head = await runGit(command, ["branch", "--show-current"], {
			cwd: repository,
		});
		expect(head.trim()).toBe("feature/128-tidy");
	});

	it("refuses a root with uncommitted changes rather than carry them over", async () => {
		await writeFile(join(repository, "README"), "changed\n");
		await expect(
			switchRootBranch(
				gitIn(command, repository),
				ISSUE_128,
				"feature/128-wip",
			),
		).rejects.toThrow(/コミットしていない変更があります/u);
		const head = await runGit(command, ["branch", "--show-current"], {
			cwd: repository,
		});
		expect(head.trim()).toBe("main");
	});

	it("refuses a branch another worktree already has", async () => {
		await ensureWorktree(
			gitIn(command, repository),
			ISSUE_128,
			"feature/128-wip",
		);
		await expect(
			switchRootBranch(
				gitIn(command, repository),
				ISSUE_128,
				"feature/128-wip",
			),
		).rejects.toThrow(/はすでに .* にチェックアウトされています/u);
	});
});

describe("an assignment's fetch: once, first", () => {
	/**
	 * A git that writes down every command it is given, in order, and then
	 * runs the real one — or, told to, fails `fetch` the way an unreachable
	 * remote does, without running it.
	 */
	async function recordingGit(failFetch = false): Promise<{
		readonly command: GitCommand;
		readonly log: () => Promise<readonly string[]>;
	}> {
		const script = join(parent, "recording-git");
		const record = join(parent, "git-commands.log");
		await writeFile(record, "");
		await writeFile(
			script,
			[
				"#!/bin/sh",
				'printf "%s\\n" "$*" >> "$DEVHUB_GIT_LOG"',
				failFetch
					? 'if [ "$1" = fetch ]; then echo "fatal: Could not read from remote repository." >&2; exit 128; fi'
					: "",
				'exec git "$@"',
				"",
			].join("\n"),
		);
		await chmod(script, 0o755);
		return {
			command: {
				...command,
				trust: TRUSTING,
				git: script,
				addedEnvironment: {
					...command.addedEnvironment,
					DEVHUB_GIT_LOG: record,
				},
			},
			log: async () =>
				(await readFile(record, "utf8"))
					.split("\n")
					.filter((line) => line.length > 0),
		};
	}

	const fetches = (log: readonly string[]) =>
		log.filter((line) => line.startsWith("fetch"));
	/** The first time the branch's existence is read (`findBranch`). */
	const firstBranchCheck = (log: readonly string[]) =>
		log.findIndex((line) => line.startsWith("for-each-ref"));

	it("fetches origin once, before the Issue's branch is looked for or started", async () => {
		await masterOrigin();
		const git = await recordingGit();
		const made = await prepareIssueCheckout(
			gitIn(git.command, repository),
			ISSUE_128,
			"feature/128-wip",
		);
		expect(made.origin).toBe("fetched");
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch --quiet -- origin"]);
		const fetched = log.indexOf("fetch --quiet -- origin");
		expect(firstBranchCheck(log)).toBeGreaterThan(fetched);
		// Which branch to start from is asked after it too, of the remote that
		// was just fetched.
		expect(log.indexOf("remote show origin")).toBeGreaterThan(fetched);
		expect(
			log.findIndex((line) => line.startsWith("worktree add")),
		).toBeGreaterThan(fetched);
	});

	it("fetches once for a pull request's branch, before it is looked for", async () => {
		await masterOrigin();
		await runGit(command, ["push", "origin", "master:patch-1"], {
			cwd: repository,
		});
		const git = await recordingGit();
		await prepareIssueCheckout(
			gitIn(git.command, repository),
			PULL_REQUEST,
			"patch-1",
		);
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch --quiet -- origin"]);
		expect(firstBranchCheck(log)).toBeGreaterThan(
			log.indexOf("fetch --quiet -- origin"),
		);
	});

	it("fetches once for a new branch in the root checkout", async () => {
		await masterOrigin();
		const git = await recordingGit();
		await prepareIssueCheckout(
			gitIn(git.command, repository),
			ISSUE_128,
			"feature/128-wip",
			{ inRoot: true },
		);
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch --quiet -- origin"]);
		expect(firstBranchCheck(log)).toBeGreaterThan(
			log.indexOf("fetch --quiet -- origin"),
		);
	});

	it("does not fetch again when the flow already did", async () => {
		await masterOrigin();
		const git = await recordingGit();
		expect(await fetchOriginFirst(gitIn(git.command, repository))).toBe(
			"fetched",
		);
		await prepareIssueCheckout(
			gitIn(git.command, repository),
			ISSUE_128,
			"feature/128-wip",
			{ origin: "fetched" },
		);
		expect(fetches(await git.log())).toEqual(["fetch --quiet -- origin"]);
	});

	it("stops on a fetch that failed, with git's reason, before any branch is read", async () => {
		await masterOrigin();
		const git = await recordingGit(true);
		const failed = await prepareIssueCheckout(
			gitIn(git.command, repository),
			ISSUE_128,
			"feature/128-wip",
		).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(failed).toBeInstanceOf(NamedFailure);
		expect((failed as NamedFailure).wire).toMatchObject({
			code: "git_fetch_failed",
			summary: expect.stringContaining(
				"Could not read from remote repository.",
			) as string,
		});
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch --quiet -- origin"]);
		expect(firstBranchCheck(log)).toBe(-1);
		expect(log.some((line) => line.startsWith("worktree add"))).toBe(false);
	});

	it("goes on from the copy on disk only when told to, asking the network nothing more", async () => {
		await masterOrigin();
		const git = await recordingGit(true);
		const made = await prepareIssueCheckout(
			gitIn(git.command, repository),
			ISSUE_128,
			"feature/128-wip",
			{ allowStaleBase: true },
		);
		expect(made.origin).toBe("on-disk");
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch --quiet -- origin"]);
		expect(log).not.toContain("remote show origin");
		const head = await runGit(command, ["rev-parse", "HEAD"], {
			cwd: made.path,
		});
		const master = await runGit(command, ["rev-parse", "origin/master"], {
			cwd: repository,
		});
		expect(head.trim()).toBe(master.trim());
	});
});
