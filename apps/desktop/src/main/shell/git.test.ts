/**
 * The git DevHub runs, against a real repository.
 *
 * Worktree creation is the one operation here that cannot be judged by reading
 * it: the rules are `git`'s, the failure modes are the filesystem's, and a mock
 * of either would only prove that this file agrees with itself. So each test
 * makes a repository in a temporary directory and asks for the same things the
 * Issue flow asks for.
 */

import {
	chmod,
	mkdtemp,
	mkdir,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/wire.js";
import { localRuntime } from "../runtime/registry.js";
import type { ExecRequest, ExecResult, Runtime } from "../runtime/runtime.js";
import { PortFailure } from "../terminal/ports.js";
import {
	ensureWorktree,
	fetchOriginFirst,
	findBranch,
	prepareIssueCheckout,
	issueBranchPlan,
	switchRootBranch,
	gitSupportsRelativeWorktrees,
	gitVersionAtLeast,
	listBranches,
	remoteForRepository,
	worktreeForBranch,
	parseWorktrees,
	readAhead,
	readCheckout,
	readRepository,
	runGit,
	saysNoRepository,
	unlockWorktree,
	workspaceFailure,
	type GitCommand,
} from "./git.js";

const command: GitCommand = {
	runtime: localRuntime(),
	git: "git",
	addedEnvironment: {
		// A repository made in a test belongs to nobody, so it must not read the
		// machine's own identity or hooks.
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_AUTHOR_NAME: "DevHub Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "DevHub Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	},
};

/** The work most of these make a worktree for: Issue #128. */
const ISSUE_128 = { kind: "issue", number: 128 } as const;
/** A pull request whose branch names no Issue: named by its own number. */
const PULL_REQUEST = { kind: "pull", number: 130 } as const;

let parent: string;
let repository: string;

beforeEach(async () => {
	// git answers with real paths, so the test measures from one too: on a
	// Mac `/tmp` is a symlink, and a fixture that kept the link would compare a
	// path against the same path spelled differently.
	parent = await realpath(await mkdtemp(join(tmpdir(), "devhub-git-")));
	repository = join(parent, "widget");
	await mkdir(repository);
	await runGit(command, ["init", "-b", "main", repository]);
	await writeFile(join(repository, "README"), "widget\n");
	await runGit(command, ["add", "README"], { cwd: repository });
	await runGit(command, ["commit", "-m", "first"], { cwd: repository });
});

afterEach(async () => {
	await rm(parent, { recursive: true, force: true });
});

describe("a git that says there is no repository", () => {
	it("is git's not a git repository, or the boundary line it ends with at a mount point", () => {
		const at = " (local: git rev-parse --show-toplevel in /mnt/plain)";
		expect(
			saysNoRepository(
				workspaceFailure(
					`fatal: not a git repository (or any of the parent directories): .git${at}`,
				),
			),
		).toBe(true);
		// git's last line at a mount point, all runGit keeps of its stderr.
		expect(
			saysNoRepository(
				workspaceFailure(
					`Stopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).${at}`,
				),
			),
		).toBe(true);
		expect(
			saysNoRepository(
				workspaceFailure(
					`fatal: detected dubious ownership in repository at '/mnt/plain'${at}`,
				),
			),
		).toBe(false);
	});
});

describe("reading a repository", () => {
	it("answers with the main worktree and the branch checked out", async () => {
		const facts = await readRepository(command, repository);
		expect(facts?.mainWorktree).toBe(repository);
		expect(facts?.branch).toBe("main");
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

describe("the worktree for a branch", () => {
	it("is a sibling of the repository, named for the repository and the Issue", async () => {
		const path = await ensureWorktree(
			command,
			repository,
			ISSUE_128,
			"feature/128-tidy",
		);
		expect(path).toBe(join(parent, "widget_128"));
		expect((await stat(path)).isDirectory()).toBe(true);
	});

	it("is the folder the caller names, exactly, whatever the branch or the Issue says (--worktree-name)", async () => {
		const path = await ensureWorktree(
			command,
			repository,
			ISSUE_128,
			"feature/128-tidy",
			{ folderName: "chosen" },
		);
		expect(path).toBe(join(parent, "chosen"));
		await expect(stat(join(parent, "widget_128"))).rejects.toThrow();
		// The branch already in another folder: refused, naming where it is.
		await expect(
			ensureWorktree(command, repository, ISSUE_128, "feature/128-tidy", {
				folderName: "other",
			}),
		).rejects.toThrow(
			/feature\/128-tidy is checked out in the worktree .*chosen, not in .*other\. Pass --worktree-name chosen/u,
		);
		// The folder taken by another branch: refused, never another name.
		await expect(
			ensureWorktree(command, repository, ISSUE_128, "feature/128-else", {
				folderName: "chosen",
			}),
		).rejects.toThrow(
			/chosen はすでに .* ではなく feature\/128-tidy のワークツリー/u,
		);
	});

	it("links to its repository by a relative path when this git can", async () => {
		// A relative link is what lets a dev container that mounts the worktree
		// and the repository side by side read it (`worktreeMount.ts`); an
		// older git gets the plain command, and the absolute link it always had.
		const path = await ensureWorktree(
			command,
			repository,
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
			command,
			repository,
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
		await ensureWorktree(command, repository, ISSUE_128, "feature/128-wip");
		await expect(
			ensureWorktree(command, repository, ISSUE_128, "feature/128-short-name"),
		).rejects.toThrow(
			/widget_128 はすでに feature\/128-short-name ではなく feature\/128-wip のワークツリーです/u,
		);
		// And nothing was made on the way.
		expect(
			await worktreeForBranch(command, repository, "feature/128-short-name"),
		).toBeUndefined();
	});

	it("checks out a branch that already exists rather than forking a new one", async () => {
		await runGit(command, ["branch", "release"], { cwd: repository });
		const path = await ensureWorktree(
			command,
			repository,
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
			command,
			repository,
			ISSUE_128,
			"feature/128-tidy",
		);
		const again = await ensureWorktree(
			command,
			repository,
			ISSUE_128,
			"feature/128-tidy",
		);
		expect(again).toBe(first);
	});

	it("finds the same place when asked from inside another worktree", async () => {
		// The parent is the *main* worktree's parent, always. Measuring from the
		// current one would nest, and where a branch lives would depend on where
		// the person happened to be standing.
		const first = await ensureWorktree(
			command,
			repository,
			ISSUE_128,
			"feature/128-tidy",
		);
		const second = await ensureWorktree(
			command,
			first,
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
			command,
			repository,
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
			command,
			repository,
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
			ensureWorktree(command, repository, ISSUE_128, "feature/128-tidy"),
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
			command,
			repository,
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
			ensureWorktree(command, repository, ISSUE_128, "feature/128-tidy"),
		).rejects.toBeInstanceOf(NamedFailure);
	});

	it("refuses a branch name that is only whitespace", async () => {
		await expect(
			ensureWorktree(command, repository, ISSUE_128, "   "),
		).rejects.toThrow(/ブランチ名を入力してください/u);
	});
});

describe("a branch for work with no Issue yet", () => {
	it("is started where it is nowhere, in a folder named for the branch", async () => {
		const path = await ensureWorktree(
			command,
			repository,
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
			command,
			repository,
			{ kind: "branch", create: true },
			"investigate-login",
		);
		expect(path).toBe(join(parent, "widget_investigate-login"));
	});

	it("is refused, when only picked, if it is nowhere", async () => {
		await expect(
			ensureWorktree(
				command,
				repository,
				{ kind: "branch" },
				"investigate-gone",
			),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
	});
});

describe("a branch that already exists somewhere", () => {
	/** A bare `origin` with one branch on it that this clone does not have. */
	async function originWith(branch: string): Promise<string> {
		const origin = join(parent, "origin.git");
		await runGit(command, ["init", "--bare", "-b", "main", origin]);
		await runGit(command, ["remote", "add", "origin", origin], {
			cwd: repository,
		});
		await runGit(command, ["push", "origin", `main:${branch}`], {
			cwd: repository,
		});
		await runGit(command, ["fetch", "origin"], { cwd: repository });
		return origin;
	}

	it("is checked out into a worktree rather than started again", async () => {
		// The pull request case: the branch is somebody's work, on origin and not
		// here. A new branch of the same name would be an empty worktree under a
		// name promising that work.
		await originWith("alice/fix-the-crash");
		const wanted = await runGit(command, ["rev-parse", "main"], {
			cwd: repository,
		});

		const path = await ensureWorktree(
			command,
			repository,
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
			command,
			repository,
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

		expect(await findBranch(command, repository, "patch-1")).toEqual({
			kind: "remote",
			ref: "refs/remotes/alice/patch-1",
		});
		const path = await ensureWorktree(
			command,
			repository,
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

	it("is nowhere at all when it is on a fork this clone has no remote for", async () => {
		// What a fork's pull request looks like from a clone that only has
		// `origin`: the branch exists on GitHub and not here, and DevHub says so
		// rather than inventing an empty branch under the same name.
		await originWith("release");
		expect(await findBranch(command, repository, "patch-1")).toBeUndefined();
		await expect(
			ensureWorktree(command, repository, PULL_REQUEST, "patch-1"),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
	});

	it("says which worktree already has it, so no second one is asked for", async () => {
		// git gives one branch one worktree and refuses a second. The person is
		// offered the folder the work is already in, which is this answer.
		const path = await ensureWorktree(
			command,
			repository,
			ISSUE_128,
			"feature/128-tidy",
		);
		expect(
			await worktreeForBranch(command, repository, "feature/128-tidy"),
		).toBe(path);
		// The repository root counts as a checkout like any other.
		expect(await worktreeForBranch(command, repository, "main")).toBe(
			repository,
		);
		expect(
			await worktreeForBranch(command, repository, "never-made"),
		).toBeUndefined();
	});

	it("names the remote that is one owner's copy of the repository", async () => {
		await runGit(
			command,
			["remote", "add", "alice", "git@github.com:Alice/Widget.git"],
			{ cwd: repository },
		);
		expect(
			await remoteForRepository(command, repository, "alice", "widget"),
		).toBe("alice");
		expect(
			await remoteForRepository(command, repository, "bob", "widget"),
		).toBeUndefined();
	});
});

describe("the branches on offer", () => {
	it("names each one once, with no remote prefix and no HEAD", async () => {
		await runGit(command, ["branch", "release"], { cwd: repository });
		expect([...(await listBranches(command, repository))].sort()).toEqual([
			"main",
			"release",
		]);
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
				locked: false,
			},
			{
				path: "/projects/widget_detached",
				branch: undefined,
				unborn: false,
				locked: false,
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
			{ path: "/projects/fresh", branch: "main", unborn: true, locked: false },
		]);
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
			ensureWorktree(command, empty, ISSUE_128, "feature/1-start"),
		).rejects.toThrow(/まだコミットが(ない|ありません)/u);
	});

	it("is not mistaken for a folder that is not a repository", async () => {
		const plain = join(parent, "not-a-repository");
		await mkdir(plain, { recursive: true });
		expect(await readRepository(command, plain)).toBeUndefined();
	});
});

describe("a git that fails", () => {
	it("throws git's own last line, not a sentence DevHub made up", async () => {
		await expect(
			runGit(command, ["checkout", "no-such-branch"], { cwd: repository }),
		).rejects.toThrow(/no-such-branch/u);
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
			command,
			repository,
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
 * A clone like `statiolake/dockim`: the default branch is `master`, and the
 * Issue's `feature/3-wip` exists nowhere yet.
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
	it("is dropped from the plan, so the Issue reads as not started", () => {
		expect(
			issueBranchPlan({ branch: "feature/3-wip", reachable: false }),
		).toEqual({ reachable: false });
		expect(
			issueBranchPlan({ branch: "feature/3-wip", reachable: true }),
		).toEqual({ branch: "feature/3-wip", reachable: true });
		expect(
			issueBranchPlan({
				branch: "feature/3-wip",
				reachable: false,
				checkedOutAt: "/x",
			}),
		).toEqual({
			branch: "feature/3-wip",
			reachable: false,
			checkedOutAt: "/x",
		});
	});

	it("is made in a worktree from a `master` default branch", async () => {
		await masterOrigin();
		const path = await ensureWorktree(
			command,
			repository,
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
			command,
			repository,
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

describe("a merged pull request whose head was deleted (master-only repo, #3)", () => {
	it("is refused rather than invented, in a worktree or the root", async () => {
		await masterOrigin();
		const merged = { kind: "pull", number: 3 } as const;
		await expect(
			ensureWorktree(command, repository, merged, "claude/gone"),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
		await expect(
			switchRootBranch(command, repository, merged, "claude/gone"),
		).rejects.toThrow(/このマシンにも、このクローンのどのリモートにも/u);
	});
});

describe("a branch in the root checkout", () => {
	it("is made from the default branch and switched to, without tracking it", async () => {
		await masterOrigin();
		await runGit(command, ["checkout", "-b", "side"], { cwd: repository });
		await writeFile(join(repository, "SIDE"), "side\n");
		await runGit(command, ["add", "SIDE"], { cwd: repository });
		await runGit(command, ["commit", "-m", "side"], { cwd: repository });

		const path = await switchRootBranch(
			command,
			repository,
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
		await switchRootBranch(command, repository, ISSUE_128, "feature/128-tidy");
		const head = await runGit(command, ["branch", "--show-current"], {
			cwd: repository,
		});
		expect(head.trim()).toBe("feature/128-tidy");
	});

	it("refuses a root with uncommitted changes rather than carry them over", async () => {
		await writeFile(join(repository, "README"), "changed\n");
		await expect(
			switchRootBranch(command, repository, ISSUE_128, "feature/128-wip"),
		).rejects.toThrow(/コミットされていない変更があります/u);
		const head = await runGit(command, ["branch", "--show-current"], {
			cwd: repository,
		});
		expect(head.trim()).toBe("main");
	});

	it("refuses a branch another worktree already has", async () => {
		await ensureWorktree(command, repository, ISSUE_128, "feature/128-wip");
		await expect(
			switchRootBranch(command, repository, ISSUE_128, "feature/128-wip"),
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
			git.command,
			repository,
			ISSUE_128,
			"feature/128-wip",
		);
		expect(made.origin).toBe("fetched");
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch origin"]);
		const fetched = log.indexOf("fetch origin");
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
			git.command,
			repository,
			PULL_REQUEST,
			"patch-1",
		);
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch origin"]);
		expect(firstBranchCheck(log)).toBeGreaterThan(log.indexOf("fetch origin"));
	});

	it("fetches once for a new branch in the root checkout", async () => {
		await masterOrigin();
		const git = await recordingGit();
		await prepareIssueCheckout(
			git.command,
			repository,
			ISSUE_128,
			"feature/128-wip",
			{ inRoot: true },
		);
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch origin"]);
		expect(firstBranchCheck(log)).toBeGreaterThan(log.indexOf("fetch origin"));
	});

	it("does not fetch again when the flow already did", async () => {
		await masterOrigin();
		const git = await recordingGit();
		expect(await fetchOriginFirst(git.command, repository)).toBe("fetched");
		await prepareIssueCheckout(
			git.command,
			repository,
			ISSUE_128,
			"feature/128-wip",
			{ origin: "fetched" },
		);
		expect(fetches(await git.log())).toEqual(["fetch origin"]);
	});

	it("stops on a fetch that failed, with git's reason, before any branch is read", async () => {
		await masterOrigin();
		const git = await recordingGit(true);
		const failed = await prepareIssueCheckout(
			git.command,
			repository,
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
		expect(fetches(log)).toEqual(["fetch origin"]);
		expect(firstBranchCheck(log)).toBe(-1);
		expect(log.some((line) => line.startsWith("worktree add"))).toBe(false);
	});

	it("goes on from the copy on disk only when told to, asking the network nothing more", async () => {
		await masterOrigin();
		const git = await recordingGit(true);
		const made = await prepareIssueCheckout(
			git.command,
			repository,
			ISSUE_128,
			"feature/128-wip",
			{ allowStaleBase: true },
		);
		expect(made.origin).toBe("on-disk");
		const log = await git.log();
		expect(fetches(log)).toEqual(["fetch origin"]);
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

describe("the environment git runs in", () => {
	/** A host with its own login environment, keeping what it is asked. */
	function host(
		answer: (request: ExecRequest) => ExecResult | Promise<ExecResult>,
	): { runtime: Runtime; seen: ExecRequest[] } {
		const seen: ExecRequest[] = [];
		const runtime = {
			id: "ssh:example-host",
			where: " on example-host",
			environment: () =>
				Promise.resolve({ HOME: "/home/u", PATH: "/usr/local/bin:/usr/bin" }),
			exec: async (request: ExecRequest) => {
				seen.push(request);
				return answer(request);
			},
		} as unknown as Runtime;
		return { runtime, seen };
	}

	const ok = (stdout = ""): ExecResult => ({
		code: 0,
		signal: null,
		stdout: Buffer.from(stdout),
		stderr: Buffer.from(""),
	});
	const refused = (stderr: string): ExecResult => ({
		code: 128,
		signal: null,
		stdout: Buffer.from(""),
		stderr: Buffer.from(stderr),
	});
	const NO_USERNAME =
		"fatal: could not read Username for 'https://github.com': No such device or address";

	it("is the host's own for a host's git, even one resolved to an absolute path", async () => {
		const { runtime, seen } = host(() => ok());
		await runGit({ runtime, git: "/usr/bin/git" }, ["fetch", "origin"]);
		expect(seen).toHaveLength(1);
		expect(seen[0]!.argv).toEqual(["/usr/bin/git", "fetch", "origin"]);
		// The host's HOME, so its ~/.gitconfig and credential helper are read.
		expect(seen[0]!.env).toEqual({
			HOME: "/home/u",
			PATH: "/usr/local/bin:/usr/bin",
		});
	});

	it("is this machine's own for git here", async () => {
		const runtime = localRuntime();
		const printed = await runGit({ runtime, git: "git" }, [
			"config",
			"--get",
			"--default",
			"none",
			"devhub.unset",
		]);
		expect(printed.trim()).toBe("none");
	});

	it("lays what a caller adds over the machine's own, and nothing else", async () => {
		const { runtime, seen } = host(() => ok());
		await runGit(
			{
				runtime,
				git: "/usr/bin/git",
				addedEnvironment: { GIT_TERMINAL_PROMPT: "0" },
			},
			["status"],
		);
		expect(seen[0]!.env).toEqual({
			HOME: "/home/u",
			PATH: "/usr/local/bin:/usr/bin",
			GIT_TERMINAL_PROMPT: "0",
		});
	});

	it("says, for a host's git that failed, which machine and what it ran", async () => {
		const { runtime } = host(() => refused(`${NO_USERNAME}\n`));
		await expect(
			runGit({ runtime, git: "/usr/bin/git" }, ["fetch", "origin"], {
				cwd: "/home/u/devhub",
			}),
		).rejects.toThrow(
			`${NO_USERNAME} (ssh:example-host: /usr/bin/git fetch origin in /home/u/devhub)`,
		);
	});

	it("names what was added, never its value", async () => {
		const { runtime } = host(() => refused("fatal: nope\n"));
		const failure = await runGit(
			{
				runtime,
				git: "/usr/bin/git",
				addedEnvironment: { GIT_ASKPASS: "/secret/path" },
			},
			["fetch"],
		).catch((error: unknown) => error as NamedFailure);
		expect((failure as NamedFailure).wire.summary).toBe(
			"fatal: nope (ssh:example-host: /usr/bin/git fetch, with GIT_ASKPASS added)",
		);
		expect(JSON.stringify((failure as NamedFailure).wire)).not.toContain(
			"/secret/path",
		);
	});

	it("says which machine for git here too", async () => {
		const runtime = {
			id: "local",
			where: "",
			environment: () => Promise.resolve({}),
			exec: () => Promise.resolve(refused("fatal: Repository not found\n")),
		} as unknown as Runtime;
		await expect(
			runGit({ runtime, git: "/usr/bin/git" }, ["fetch", "origin"], {
				cwd: "/Users/u/devhub",
			}),
		).rejects.toThrow(
			"fatal: Repository not found (local: /usr/bin/git fetch origin in /Users/u/devhub)",
		);
	});

	it("says which machine for a git that never answered", async () => {
		const { runtime } = host(() => {
			throw new PortFailure("timed_out");
		});
		await expect(
			runGit({ runtime, git: "/usr/bin/git" }, ["fetch", "origin"], {
				cwd: "/home/u/devhub",
				timeoutMs: 5000,
			}),
		).rejects.toThrow(
			"git fetch が 5 秒以内に応答しませんでした。 (ssh:example-host: /usr/bin/git fetch origin in /home/u/devhub)",
		);
	});

	it("puts the machine and command in a failed fetch's question, as git_fetch_failed", async () => {
		const { runtime, seen } = host((request) =>
			request.argv[1] === "remote"
				? ok(
						request.argv[2] === "get-url"
							? "https://github.com/someone/devhub.git\n"
							: "origin\n",
					)
				: refused(`${NO_USERNAME}\n`),
		);
		const failure = await fetchOriginFirst(
			{ runtime, git: "/usr/bin/git" },
			"/home/u/devhub",
		).catch((error: unknown) => error as NamedFailure);
		expect(failure).toBeInstanceOf(NamedFailure);
		expect((failure as NamedFailure).wire).toMatchObject({
			code: "git_fetch_failed",
			summary: `最新の変更を取得できませんでした: ${NO_USERNAME} (ssh:example-host: /usr/bin/git fetch origin in /home/u/devhub)`,
		});
		// Every git of the fetch ran in the host's environment.
		for (const request of seen) expect(request.env?.["HOME"]).toBe("/home/u");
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

	it("unlocks a locked worktree, and leaves an unlocked or missing one alone", async () => {
		const other = join(parent, "other");
		await runGit(command, ["worktree", "add", "-q", "-b", "other", other], {
			cwd: repository,
		});
		await unlockWorktree(command, repository, other);
		await runGit(command, ["worktree", "lock", other], { cwd: repository });
		expect(
			parseWorktrees(
				await runGit(command, ["worktree", "list", "--porcelain"], {
					cwd: repository,
				}),
			).find((one) => one.path === other)?.locked,
		).toBe(true);
		await unlockWorktree(command, repository, other);
		expect(
			parseWorktrees(
				await runGit(command, ["worktree", "list", "--porcelain"], {
					cwd: repository,
				}),
			).find((one) => one.path === other)?.locked,
		).toBe(false);
		await unlockWorktree(command, repository, join(parent, "never-made"));
		await expect(unlockWorktree(broken, repository, other)).rejects.toThrow();
	});
});

describe("a clone's main checkout, as git says (project-items#131)", () => {
	/** A host whose git answers through `answer`, keeping what it was asked. */
	function host(
		answer: (request: ExecRequest) => ExecResult | Promise<ExecResult>,
	): { command: GitCommand; seen: ExecRequest[] } {
		const seen: ExecRequest[] = [];
		const runtime = {
			id: "ssh:loaded-host",
			where: " on loaded-host",
			environment: () => Promise.resolve({ HOME: "/home/u" }),
			exec: async (request: ExecRequest) => {
				seen.push(request);
				return answer(request);
			},
		} as unknown as Runtime;
		return { command: { runtime, git: "/usr/bin/git" }, seen };
	}
	const said = (code: number, stdout: string, stderr = ""): ExecResult => ({
		code,
		signal: null,
		stdout: Buffer.from(stdout),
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
		expect(await readCheckout(command, repository)).toEqual({ kind: "main" });
		expect(await readCheckout(command, worktree)).toEqual({
			kind: "not",
			why: "worktree",
		});
		const sub = join(repository, "sub");
		await mkdir(sub);
		expect(await readCheckout(command, sub)).toEqual({
			kind: "not",
			why: "subfolder",
		});
	});

	it("is not a repository with no origin, nor a plain folder", async () => {
		expect(await readCheckout(command, repository)).toEqual({
			kind: "not",
			why: "no-origin",
		});
		const plain = join(parent, "plain");
		await mkdir(plain);
		expect(await readCheckout(command, plain)).toEqual({
			kind: "not",
			why: "no-repository",
		});
	});

	it("is asked of the host's git, in the folder there", async () => {
		const { command: there, seen } = host((request) =>
			request.argv[1] === "remote"
				? said(0, "origin\n")
				: said(0, "false\n\n.git\n.git\n"),
		);
		expect(await readCheckout(there, "/home/u/src/app")).toEqual({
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
		const answer = await readCheckout(there, "/home/u/src/app");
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
		expect(await readCheckout(there, "/home/u/src/app")).toEqual({
			kind: "unknown",
			reason: expect.stringContaining(
				"ssh: connect to host loaded-host port 22: Connection timed out",
			) as unknown as string,
		});
	});

	it("could not tell when git's remote list failed after the checkout answered", async () => {
		const { command: there } = host((request) =>
			request.argv[1] === "remote"
				? said(128, "", "fatal: unable to read config\n")
				: said(0, "false\n\n.git\n.git\n"),
		);
		const answer = await readCheckout(there, "/home/u/src/app");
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
		expect(await readCheckout(there, "/home/u/plain")).toEqual({
			kind: "not",
			why: "no-repository",
		});
	});
});
