import { command } from "./gitRepository.testKit.js";
import { looseBeyondTold, looseTold } from "../../model/looseCommits.js";
/**
 * Against a real repository and a real file system: what `git worktree remove`
 * refuses, what `stat` says when a parent's permission bit changes, and what
 * git leaves behind when it half succeeds.
 */

import { needs } from "../../model/needs.testKit.js";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/failure.js";
import { localRuntime } from "../runtime/registry.js";
import { runGit, gitIn } from "./git.js";
import { listWorktrees, ORCHESTRATOR_LOCK_REASON } from "./gitReadings.js";
import { lacksPermissions } from "../../model/scratch.testKit.js";
import { busy, CLEAN } from "../../model/closeInspection.js";
import { LeftoverWork } from "../orchestrator/taskEndings.js";
import {
	checkTaskWorktrees,
	readLeftovers,
} from "../orchestrator/taskWorktrees.js";
import {
	disposeWorktreeFolder,
	readWorktreeFolder,
	refuseUntoldCommits,
} from "./worktreeFolder.js";
import { folderIsDirectory } from "./folderThere.js";
import { makeTempDir } from "../../model/temp.testKit.js";

let parent: string;
let repository: string;
let locked: string | undefined;

async function listedWorktrees(): Promise<readonly string[]> {
	const listing = await runGit(command, ["worktree", "list", "--porcelain"], {
		cwd: repository,
	});
	return listing
		.split("\n")
		.filter((line) => line.startsWith("worktree "))
		.map((line) => line.slice("worktree ".length));
}

async function addWorktree(name: string): Promise<string> {
	const path = join(parent, name);
	await runGit(command, ["worktree", "add", "-b", name, path], {
		cwd: repository,
	});
	return path;
}

const commitEmpty = (path: string) =>
	runGit(
		command,
		["commit", "--quiet", "--allow-empty", "--message", "loose"],
		{ cwd: path },
	);

/** Off its branch, with `commits` that no branch has. */
async function detach(path: string, commits: number): Promise<void> {
	await runGit(command, ["switch", "--quiet", "--detach"], { cwd: path });
	for (let made = 0; made < commits; made += 1) await commitEmpty(path);
}

beforeEach(async () => {
	// git answers with real paths.
	parent = makeTempDir("devhub-worktree-");
	repository = join(parent, "widget");
	await mkdir(repository);
	await runGit(command, ["init", "-b", "main", repository]);
	await writeFile(join(repository, "README.md"), "widget\n");
	await runGit(command, ["add", "."], { cwd: repository });
	await runGit(command, ["commit", "-m", "first"], { cwd: repository });
	locked = undefined;
});

afterEach(async () => {
	if (locked !== undefined) await chmod(locked, 0o755);
});

describe("what a folder says about itself", () => {
	it("reads a linked worktree's repository off its `.git` file", async () => {
		const path = await addWorktree("feature");
		expect(await readWorktreeFolder(localRuntime(), path)).toEqual({
			root: path,
			mainWorktree: repository,
			gitdir: join(repository, ".git", "worktrees", "feature"),
		});
	});

	it("reads the same off a `.git` file that names the record from the folder (`--relative-paths`)", async () => {
		const path = await addWorktree("feature");
		const gitdir = join(repository, ".git", "worktrees", "feature");
		await writeFile(join(path, ".git"), `gitdir: ${relative(path, gitdir)}\n`);
		expect(await readWorktreeFolder(localRuntime(), path)).toEqual({
			root: path,
			mainWorktree: repository,
			gitdir,
		});
	});

	it("says nothing about the repository itself, whose `.git` is a directory", async () => {
		expect(
			await readWorktreeFolder(localRuntime(), repository),
		).toBeUndefined();
	});

	it("says nothing about a plain folder", async () => {
		const plain = join(parent, "plain");
		await mkdir(plain);
		expect(await readWorktreeFolder(localRuntime(), plain)).toBeUndefined();
	});

	it("still recognises a worktree git has forgotten", async () => {
		// As a half-finished `git worktree remove` leaves it: the record is gone, the
		// folder is not.
		const path = await addWorktree("feature");
		await rm(join(repository, ".git", "worktrees"), {
			recursive: true,
			force: true,
		});
		expect(await listedWorktrees()).not.toContain(path);
		expect(await readWorktreeFolder(localRuntime(), path)).toEqual({
			root: path,
			mainWorktree: repository,
			gitdir: join(repository, ".git", "worktrees", "feature"),
		});
	});
});

describe("a folder that cannot be read", () => {
	it(
		"is not reported as a folder that is gone",
		needs(lacksPermissions),
		async () => {
			const path = await addWorktree("feature");
			locked = parent;
			await chmod(parent, 0o000);
			await expect(
				folderIsDirectory(localRuntime(), path),
			).rejects.toBeInstanceOf(NamedFailure);
			await expect(
				folderIsDirectory(localRuntime(), path),
			).rejects.toMatchObject({
				wire: {
					summary: expect.stringContaining("権限がありません"),
					technical: "EACCES",
				},
			});
		},
	);

	it("names the path it could not read", needs(lacksPermissions), async () => {
		const path = await addWorktree("feature");
		locked = parent;
		await chmod(parent, 0o000);
		await expect(folderIsDirectory(localRuntime(), path)).rejects.toMatchObject(
			{
				wire: { summary: expect.stringContaining(path) },
			},
		);
	});
});

describe("disposing of a worktree", () => {
	it("removes the folder and git's record of it", async () => {
		const path = await addWorktree("feature");
		await disposeWorktreeFolder(gitIn(command, repository), path, false);
		await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
		expect(await listedWorktrees()).not.toContain(path);
	});

	it("prunes the record when the folder is already gone", async () => {
		const path = await addWorktree("feature");
		await rm(path, { recursive: true, force: true });
		await disposeWorktreeFolder(gitIn(command, repository), path, false);
		expect(await listedWorktrees()).not.toContain(path);
	});

	it("lets git refuse a worktree with work in it", async () => {
		const path = await addWorktree("feature");
		await writeFile(join(path, "scratch.txt"), "unsaved\n");
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), path, false),
		).rejects.toBeInstanceOf(NamedFailure);
		expect(await stat(join(path, "scratch.txt"))).toBeTruthy();
		expect(await listedWorktrees()).toContain(path);
	});

	it("removes a worktree with work in it once the person has been asked", async () => {
		const path = await addWorktree("feature");
		await writeFile(join(path, "scratch.txt"), "unsaved\n");
		await disposeWorktreeFolder(gitIn(command, repository), path, true);
		await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
		expect(await listedWorktrees()).not.toContain(path);
	});

	it("keeps commits no branch has that nobody was told of, until a branch has them", async () => {
		const path = await addWorktree("feature");
		await detach(path, 1);
		for (const force of [false, true])
			await expect(
				disposeWorktreeFolder(gitIn(command, repository), path, force),
			).rejects.toMatchObject({
				wire: {
					summary: expect.stringContaining(
						"どのブランチにもないコミットが 1 件",
					),
				},
			});
		// Told of fewer than there are.
		await commitEmpty(path);
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), path, true, {
				kind: "busy",
				count: 1,
			}),
		).rejects.toMatchObject({
			wire: { summary: expect.stringContaining("コミットが 2 件") },
		});
		expect(await listedWorktrees()).toContain(path);
		// Read before a task's cleanup stops anything.
		const left = await readLeftovers({ git: command, root: path });
		expect(left.changed).toBe(0);
		expect(left.left).toEqual([
			{
				root: path,
				reason: expect.stringContaining("どのブランチにもないコミット 2 件"),
			},
		]);
		const told = (count: number) =>
			readLeftovers({ git: command, root: path, told: busy(count) });
		expect(await told(2)).toMatchObject({ loose: 2, left: [] });
		expect((await told(1)).left).toEqual(left.left);

		await runGit(command, ["branch", "kept"], { cwd: path });
		expect((await readLeftovers({ git: command, root: path })).left).toEqual(
			[],
		);
		await disposeWorktreeFolder(gitIn(command, repository), path, false);
		await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("a count of them keeps the worktree beyond what was told, for each asker alike", async () => {
		const path = await addWorktree("feature");
		await detach(path, 2);
		for (const [told, kept] of [
			[undefined, true],
			[0, true],
			[1, true],
			[2, false],
			[3, false],
		] as const) {
			const of = looseTold(told === undefined ? {} : { looseTold: told });
			expect(looseBeyondTold(2, of)).toBe(kept ? 2 : 0);
			const tree = { git: command, root: path, told: of };
			expect((await readLeftovers(tree)).left).toHaveLength(kept ? 1 : 0);
			for (const discard of [false, true]) {
				const checked = checkTaskWorktrees([tree], discard);
				if (kept)
					await expect(checked).rejects.toMatchObject({
						leftovers: [
							{ root: path, reason: expect.stringContaining("コミット 2 件") },
						],
					});
				else await checked;
			}
			const refused = refuseUntoldCommits(gitIn(command, path), of);
			if (kept)
				await expect(refused).rejects.toMatchObject({
					wire: { summary: expect.stringContaining("コミットが 2 件") },
				});
			else await refused;
		}
	});

	it("one that cannot be counted is never none, but for whoever was told so and went on", async () => {
		const path = await addWorktree("feature");
		// HEAD names a commit that is not there: git cannot count from it.
		await writeFile(
			join(repository, ".git", "worktrees", "feature", "HEAD"),
			`${"1".repeat(40)}\n`,
		);
		for (const told of [CLEAN, busy(9)]) {
			await expect(
				refuseUntoldCommits(gitIn(command, path), told),
			).rejects.toBeInstanceOf(Error);
			await expect(
				checkTaskWorktrees([{ git: command, root: path, told }], true),
			).rejects.not.toBeInstanceOf(LeftoverWork);
		}
		await refuseUntoldCommits(gitIn(command, path), {
			kind: "unknown",
			diagnostic: "close_commits_unknown",
		});
	});

	it("removes them for the person who was told of them", async () => {
		for (const told of [
			{ kind: "busy", count: 1 },
			{ kind: "unknown", diagnostic: "close_commits_unknown" },
		] as const) {
			const path = await addWorktree(`feature-${told.kind}`);
			await detach(path, 1);
			await disposeWorktreeFolder(
				gitIn(command, repository),
				path,
				false,
				told,
			);
			await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
		}
	});

	it("removes a clean worktree detached where a branch is", async () => {
		const path = await addWorktree("feature");
		await detach(path, 0);
		await disposeWorktreeFolder(gitIn(command, repository), path, false);
		await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it(
		"fails, and deletes nothing, when the folder cannot be read",
		needs(lacksPermissions),
		async () => {
			// A `stat` that fails with EACCES is not a folder that is gone: pruning
			// git's record then would leave a folder full of work that nothing in git
			// remembers.
			const path = await addWorktree("feature");
			await writeFile(join(path, "scratch.txt"), "unsaved\n");
			locked = parent;
			await chmod(parent, 0o000);
			await expect(
				disposeWorktreeFolder(gitIn(command, repository), path, true),
			).rejects.toMatchObject({
				wire: {
					summary: expect.stringContaining("権限がありません"),
					technical: "EACCES",
				},
			});
			await chmod(parent, 0o755);
			locked = undefined;
			expect(await listedWorktrees()).toContain(path);
			expect(await readFile(join(path, "scratch.txt"), "utf8")).toBe(
				"unsaved\n",
			);
		},
	);

	it("finishes the job when git removed its record and left the folder", async () => {
		const path = await addWorktree("feature");
		await writeFile(join(path, "scratch.txt"), "unsaved\n");
		await rm(join(repository, ".git", "worktrees"), {
			recursive: true,
			force: true,
		});
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), path, false),
		).rejects.toMatchObject({
			wire: { summary: expect.stringContaining("git の記録が消えていて") },
		});
		expect(await readFile(join(path, "scratch.txt"), "utf8")).toBe("unsaved\n");
		await disposeWorktreeFolder(gitIn(command, repository), path, true);
		await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("a folder git keeps no record of any more is work left, never read as nothing (`readLeftovers`)", async () => {
		const worktree = await addWorktree("feature");
		await rm(join(repository, ".git", "worktrees"), {
			recursive: true,
			force: true,
		});
		const left = await readLeftovers({ git: command, root: worktree });
		expect(left.changed).toBe(1);
		expect(left.left).toEqual([
			{
				root: worktree,
				reason:
					"git の記録が消えていて、残っているものを確かめられない（フォルダだけが残っている）",
			},
		]);
	});

	it("is refused with a new file in it, whatever git is set to show, and stays locked as it was", async () => {
		const path = await addWorktree("feature");
		await writeFile(join(path, "scratch.txt"), "unsaved\n");
		await runGit(command, ["config", "status.showUntrackedFiles", "no"], {
			cwd: repository,
		});
		const lock = async () =>
			(await listWorktrees(gitIn(command, repository))).find(
				(one) => one.path === path,
			)?.lock;
		await runGit(
			command,
			["worktree", "lock", "--reason", ORCHESTRATOR_LOCK_REASON, path],
			{ cwd: repository },
		);
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), path, false),
		).rejects.toBeInstanceOf(NamedFailure);
		expect(await readFile(join(path, "scratch.txt"), "utf8")).toBe("unsaved\n");
		expect(await lock()).toBe(ORCHESTRATOR_LOCK_REASON);
	});

	it("whose folder is gone is forgotten alone: another that is not there keeps its record", async () => {
		const gone = await addWorktree("feature");
		const elsewhere = await addWorktree("elsewhere");
		await rm(gone, { recursive: true });
		await rm(elsewhere, { recursive: true });
		await disposeWorktreeFolder(gitIn(command, repository), gone, false);
		expect(await listedWorktrees()).toEqual([repository, elsewhere]);
	});

	it("never deletes a folder that does not name this repository", async () => {
		const stranger = join(parent, "stranger");
		await mkdir(stranger);
		await writeFile(join(stranger, "keep.txt"), "mine\n");
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), stranger, true),
		).rejects.toBeInstanceOf(NamedFailure);
		expect(await readFile(join(stranger, "keep.txt"), "utf8")).toBe("mine\n");
		// Another repository's worktree, whose record that one lost.
		await writeFile(
			join(stranger, ".git"),
			`gitdir: ${join(parent, "other", ".git", "worktrees", "stranger")}\n`,
		);
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), stranger, true),
		).rejects.toBeInstanceOf(NamedFailure);
		expect(await readFile(join(stranger, "keep.txt"), "utf8")).toBe("mine\n");
	});

	it(
		"still disposes of the worktree on a retry after a failure",
		needs(lacksPermissions),
		async () => {
			const path = await addWorktree("feature");
			await writeFile(join(path, "scratch.txt"), "unsaved\n");
			locked = parent;
			await chmod(parent, 0o000);
			await expect(
				disposeWorktreeFolder(gitIn(command, repository), path, true),
			).rejects.toBeTruthy();
			await chmod(parent, 0o755);
			locked = undefined;
			await disposeWorktreeFolder(gitIn(command, repository), path, true);
			await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
			expect(await listedWorktrees()).not.toContain(path);
		},
	);
});
