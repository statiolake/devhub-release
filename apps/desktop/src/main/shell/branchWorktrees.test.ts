/**
 * Branches as places to work, against a real repository: the workspace
 * picker's branch rows (`listBranchCandidates`, `ensureWorktree` with a
 * branch as the work) and a session resumed in the worktree it ran in
 * (`sessionWorktree.ts`), made again when it has been removed.
 *
 * Like `git.test.ts`, each test makes a repository in a temporary directory:
 * the rules being tested are git's.
 */

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localRuntime } from "../runtime/registry.js";
import type { ExecRequest, Runtime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	branchCandidates,
	listBranchCandidates,
	parseWorktrees,
} from "./gitReadings.js";
import { ensureWorktree, wantedWorktree } from "./gitCheckouts.js";
import { runGit, type GitCommand } from "./git.js";
import { TRUSTING } from "./gitRepository.testKit.js";
import {
	repositoryWorktrees,
	sessionWorktree,
	type SessionWorktreeTarget,
} from "./sessionWorktree.js";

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

const BRANCH = { kind: "branch" } as const;

/** Where a session of another worktree goes on, made again when it is gone. */
const resumeFolder = async (
	git: GitCommand,
	clone: string,
	worktree: SessionWorktreeTarget,
) => (await wantedWorktree(git, sessionWorktree(clone, worktree))).path;

let parent: string;
let repository: string;

/** A commit on `branch` (made from `main`), dated `seconds` after the epoch. */
async function commitOn(branch: string, seconds: number): Promise<void> {
	await runGit(command, ["branch", branch, "main"], { cwd: repository });
	await runGit(command, ["worktree", "add", join(parent, "tmp"), branch], {
		cwd: repository,
	});
	await writeFile(join(parent, "tmp", branch.replace(/\//gu, "-")), "x\n");
	await runGit(command, ["add", "."], { cwd: join(parent, "tmp") });
	const date = `@${String(seconds)} +0000`;
	// The committer date is what `--sort=-committerdate` reads.
	const dated: GitCommand = {
		...command,
		addedEnvironment: { ...command.addedEnvironment, GIT_COMMITTER_DATE: date },
	};
	await runGit(dated, ["commit", "-m", branch, "--date", date], {
		cwd: join(parent, "tmp"),
	});
	await runGit(command, ["worktree", "remove", join(parent, "tmp")], {
		cwd: repository,
	});
}

/** A bare `origin` this clone fetched, with `branch` on it and not here. */
async function originWith(branch: string): Promise<void> {
	const origin = join(parent, "origin.git");
	await runGit(command, ["init", "--bare", "-b", "main", origin]);
	await runGit(command, ["remote", "add", "origin", origin], {
		cwd: repository,
	});
	await runGit(command, ["push", "origin", "main", `main:${branch}`], {
		cwd: repository,
	});
	await runGit(command, ["fetch", "origin"], { cwd: repository });
}

beforeEach(async () => {
	parent = await realpath(await mkdtemp(join(tmpdir(), "devhub-branches-")));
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

describe("the branches the workspace picker offers", () => {
	it("are local and remote-only ones, newest commit first, each once, with where each is checked out", async () => {
		await originWith("alice/review");
		await commitOn("old-work", 1_000_000_000);
		await commitOn("feature/128-new", 2_000_000_000);
		const worktree = await ensureWorktree(
			command,
			repository,
			BRANCH,
			"feature/128-new",
		);

		const branches = await listBranchCandidates(command, repository);
		const names = branches.map((branch) => branch.name);
		expect(names[0]).toBe("feature/128-new");
		expect(names.at(-1)).toBe("old-work");
		// `origin/main` is `main`, which is local: offered once.
		expect(names.filter((name) => name === "main")).toHaveLength(1);
		expect(branches.find((each) => each.name === "main")).toMatchObject({
			worktree: repository,
		});
		expect(branches.find((each) => each.name === "feature/128-new")).toEqual({
			name: "feature/128-new",
			committedAt: 2_000_000_000_000,
			worktree,
		});
		expect(branches.find((each) => each.name === "alice/review")).toMatchObject(
			{ remote: "origin" },
		);
		expect(names).not.toContain("HEAD");
	});

	it("are branches and nothing else, with HEAD detached and a remote's HEAD known", async () => {
		await originWith("alice/review");
		await runGit(command, ["remote", "set-head", "origin", "main"], {
			cwd: repository,
		});
		await runGit(command, ["switch", "--detach"], { cwd: repository });
		const branches = await listBranchCandidates(command, repository);
		expect(branches.map((branch) => branch.name).sort()).toEqual([
			"alice/review",
			"main",
		]);
	});

	it("reads a remote whose name has a slash in it, and prefers origin's copy of a branch two remotes have", () => {
		const refs = [
			"30\trefs/remotes/my/fork/topic",
			"20\trefs/remotes/upstream/shared",
			"10\trefs/remotes/origin/shared",
			"5\trefs/remotes/origin/HEAD",
			"1\trefs/heads/main",
		].join("\n");
		expect(
			branchCandidates(
				refs,
				parseWorktrees("worktree /w\nHEAD abc\nbranch refs/heads/main\n"),
				["origin", "upstream", "my/fork", "my"],
			),
		).toEqual([
			{ name: "topic", remote: "my/fork", committedAt: 30_000 },
			{ name: "shared", remote: "origin", committedAt: 10_000 },
			{ name: "main", committedAt: 1_000, worktree: "/w" },
		]);
	});
});

describe("a worktree somebody is shown the making of", () => {
	const CREATE = { kind: "branch", create: true } as const;
	const branches = async () =>
		(
			await runGit(command, ["branch", "--format=%(refname:short)"], {
				cwd: repository,
			})
		)
			.trim()
			.split("\n");
	const worktrees = async () =>
		parseWorktrees(
			await runGit(command, ["worktree", "list", "--porcelain"], {
				cwd: repository,
			}),
		).map((one) => one.path);

	it("says that it waits for the one before it, and then that it is made", async () => {
		const said: string[] = [];
		await originWith("topic");
		await Promise.all([
			ensureWorktree(command, repository, CREATE, "first"),
			ensureWorktree(command, repository, CREATE, "second", {
				says: (step) => said.push(step),
			}),
		]);
		expect(said.at(-1)).toBe("worktree");
		expect(said.filter((step) => step === "waiting_for_git").length).toBe(
			said.length - 1,
		);
	});

	it("left before its turn is not made", async () => {
		await originWith("topic");
		const cancel = new CancellationToken();
		const first = ensureWorktree(command, repository, CREATE, "first");
		const second = ensureWorktree(command, repository, CREATE, "second", {
			cancel,
			says: () => {
				cancel.cancel();
			},
		});
		await expect(second).rejects.toMatchObject({ code: "cancelled" });
		await first;
		// A turn after it, so that whatever it would have done is done.
		await ensureWorktree(command, repository, CREATE, "third");
		expect(await branches()).not.toContain("second");
		expect(await worktrees()).not.toContain(join(parent, "widget_second"));
	});

	it("left while git makes it is taken away, with the branch made for it and no other", async () => {
		await originWith("topic");
		await commitOn("mine", 1_000_000_000);
		for (const [name, stays] of [
			["fresh", false],
			["mine", true],
		] as const) {
			const cancel = new CancellationToken();
			// A git that is left as it starts to make the worktree.
			const leaving: GitCommand = {
				...command,
				runtime: Object.assign(Object.create(command.runtime) as Runtime, {
					exec: (request: ExecRequest) => {
						const answer = command.runtime.exec(request);
						if (request.argv.includes("add")) cancel.cancel();
						return answer;
					},
				}),
			};
			await expect(
				ensureWorktree(leaving, repository, CREATE, name, { cancel }),
			).rejects.toMatchObject({ code: "cancelled" });
			await ensureWorktree(command, repository, CREATE, `after-${name}`);
			expect(await worktrees()).not.toContain(join(parent, `widget_${name}`));
			expect((await branches()).includes(name)).toBe(stays);
		}
	});

	it("left while git makes it stays, with its branch, when a hook has put files in it, and is told with why", async () => {
		await mkdir(join(repository, ".git", "hooks"), { recursive: true });
		await writeFile(
			join(repository, ".git", "hooks", "post-checkout"),
			"#!/bin/sh\necho left > left-by-a-hook\n",
			{ mode: 0o755 },
		);
		const cancel = new CancellationToken();
		const leaving: GitCommand = {
			...command,
			// Its hook runs.
			trust: TRUSTING,
			runtime: Object.assign(Object.create(command.runtime) as Runtime, {
				exec: (request: ExecRequest) => {
					const answer = command.runtime.exec(request);
					if (request.argv.includes("add")) cancel.cancel();
					return answer;
				},
			}),
		};
		const left: string[] = [];
		await expect(
			ensureWorktree(leaving, repository, CREATE, "kept", {
				cancel,
				stays: (path, reason) => left.push(path, reason),
			}),
		).rejects.toMatchObject({ code: "cancelled" });
		await ensureWorktree(command, repository, CREATE, "after-kept");
		const kept = join(parent, "widget_kept");
		expect(left).toEqual([kept, expect.stringContaining(kept)]);
		expect(await worktrees()).toContain(kept);
		expect(await branches()).toContain("kept");
	});
});

describe("a worktree for a branch picked by name", () => {
	it("is the folder it is checked out in already", async () => {
		expect(await ensureWorktree(command, repository, BRANCH, "main")).toBe(
			repository,
		);
	});

	it("goes beside the repository, named for the branch, or for the Issue it carries", async () => {
		await commitOn("release/2.0", 1_000_000_000);
		await commitOn("feature/128-x", 1_000_000_000);
		expect(
			await ensureWorktree(command, repository, BRANCH, "release/2.0"),
		).toBe(join(parent, "widget_release-2.0"));
		expect(
			await ensureWorktree(command, repository, BRANCH, "feature/128-x"),
		).toBe(join(parent, "widget_128"));
	});

	it("checks a remote-only branch out as a local branch that tracks it", async () => {
		await originWith("alice/review");
		const path = await ensureWorktree(
			command,
			repository,
			BRANCH,
			"alice/review",
		);
		expect(path).toBe(join(parent, "widget_alice-review"));
		expect(
			(
				await runGit(
					command,
					["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
					{ cwd: path },
				)
			).trim(),
		).toBe("origin/alice/review");
	});

	it("is refused for a branch that is nowhere, rather than starting one", async () => {
		await expect(
			ensureWorktree(command, repository, BRANCH, "never-was"),
		).rejects.toThrow(
			/never-was はこのマシンにも、このクローンのどのリモートにももうありません/u,
		);
	});
});

describe("a session of another worktree, gone on with there", () => {
	it("knows the repository's checkouts and where DevHub's worktrees of it go", async () => {
		await commitOn("topic", 1_000_000_000);
		const topic = await ensureWorktree(command, repository, BRANCH, "topic");
		expect(await repositoryWorktrees(command, topic)).toEqual({
			worktrees: [
				{ path: repository, branch: "main" },
				{ path: topic, branch: "topic" },
			],
			siblingPrefix: join(parent, "widget_"),
			removed: [],
		});
		// What DevHub removed from this clone is asked by its main worktree;
		// one that is a worktree again is git's to say.
		const asked: string[] = [];
		const withRemoved = await repositoryWorktrees(command, topic, (clone) => {
			asked.push(clone);
			return [
				{ path: join(parent, "named"), branch: "old" },
				{ path: topic, branch: "topic" },
			];
		});
		expect(asked).toEqual([repository]);
		expect(withRemoved?.removed).toEqual([
			{ path: join(parent, "named"), branch: "old" },
		]);
		const plain = join(parent, "plain");
		await mkdir(plain);
		expect(await repositoryWorktrees(command, plain)).toBeUndefined();
	});

	it("is refused with git's reason when git fails for anything but there being no repository, never read as none", async () => {
		// A git that cannot read the repository's config, as one does whose
		// file the person cannot read: a failure, not "not a git repository".
		const refusing = join(parent, "refusing-git");
		await writeFile(
			refusing,
			"#!/bin/sh\necho \"fatal: unable to access '$PWD/.git/config': Permission denied\" >&2\nexit 128\n",
			{ mode: 0o755 },
		);
		await expect(
			repositoryWorktrees({ ...command, git: refusing }, repository),
		).rejects.toThrow(
			/.* があるリポジトリのワークツリーを読み取れなかったため、ほかのワークツリーのセッションを一覧できません: fatal: unable to access '.*\/\.git\/config': Permission denied/u,
		);
	});

	it("is its own folder while that is there", async () => {
		await commitOn("topic", 1_000_000_000);
		const topic = await ensureWorktree(command, repository, BRANCH, "topic");
		expect(
			await resumeFolder(command, repository, { root: topic, branch: "topic" }),
		).toBe(topic);
	});

	it("makes a removed worktree again at the folder it ran in", async () => {
		await commitOn("topic", 1_000_000_000);
		const ran = join(parent, "widget_my-old-name");
		await runGit(command, ["worktree", "add", ran, "topic"], {
			cwd: repository,
		});
		await runGit(command, ["worktree", "remove", ran], { cwd: repository });

		expect(
			await resumeFolder(command, repository, { root: ran, branch: "topic" }),
		).toBe(ran);
		expect(
			(
				await runGit(command, ["rev-parse", "--abbrev-ref", "HEAD"], {
					cwd: ran,
				})
			).trim(),
		).toBe("topic");
	});

	it("makes it at the usual name when something else holds that folder now, or goes where the branch is checked out", async () => {
		await commitOn("topic", 1_000_000_000);
		await commitOn("other", 1_000_000_000);
		const ran = join(parent, "widget_taken");
		await runGit(command, ["worktree", "add", ran, "other"], {
			cwd: repository,
		});
		expect(
			await resumeFolder(command, repository, {
				root: join(parent, "widget_gone"),
				branch: "other",
			}),
		).toBe(ran);
		await mkdir(join(parent, "widget_gone"));
		await rm(join(parent, "widget_gone"), { recursive: true });
		await writeFile(join(parent, "widget_gone"), "a file in the way\n");
		expect(
			await resumeFolder(command, repository, {
				root: join(parent, "widget_gone"),
				branch: "topic",
			}),
		).toBe(join(parent, "widget_topic"));
	});

	it("makes a worktree whose session recorded no branch again, on a new branch named for its folder cut from the default branch", async () => {
		const made = await resumeFolder(command, repository, {
			root: join(parent, "widget_x"),
		});
		expect(made).toBe(join(parent, "widget_x"));
		expect(
			(
				await runGit(command, ["branch", "--show-current"], { cwd: made })
			).trim(),
		).toBe("widget_x");
		expect(
			(await runGit(command, ["rev-parse", "HEAD"], { cwd: made })).trim(),
		).toBe(
			(
				await runGit(command, ["rev-parse", "main"], { cwd: repository })
			).trim(),
		);
	});

	it("makes a worktree whose branch is gone too again, at its folder, on that branch cut again from the default branch", async () => {
		// A case seen in use: the worktree was removed, then its branch deleted.
		await commitOn("topic", 1_000_000_000);
		const ran = join(parent, "widget_topic");
		await runGit(command, ["worktree", "add", ran, "topic"], {
			cwd: repository,
		});
		await runGit(command, ["worktree", "remove", ran], { cwd: repository });
		await runGit(command, ["branch", "-D", "topic"], { cwd: repository });

		const made = await resumeFolder(command, repository, {
			root: ran,
			branch: "topic",
		});
		expect(made).toBe(ran);
		expect(
			(
				await runGit(command, ["branch", "--show-current"], { cwd: made })
			).trim(),
		).toBe("topic");
		expect(
			(await runGit(command, ["rev-parse", "HEAD"], { cwd: made })).trim(),
		).toBe(
			(
				await runGit(command, ["rev-parse", "main"], { cwd: repository })
			).trim(),
		);
		expect(await realpath(ran)).toBe(ran);
	});
});
