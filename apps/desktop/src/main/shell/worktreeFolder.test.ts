import { command } from "./gitRepository.testKit.js";
import { looseBeyondTold, looseTold } from "../../model/looseCommits.js";
/**
 * What a folder says about itself, and what a disposal does about it.
 *
 * Against a real repository and a real filesystem, because every fact under
 * test belongs to one of those two: what `git worktree remove` refuses, what
 * `stat` reports when a parent's permission bit changes, and what git leaves
 * behind when it half-succeeds. A mock of either would only prove that this
 * file agrees with itself.
 */

import { needs } from "../../model/needs.testKit.js";
import {
	chmod,
	mkdir,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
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

let parent: string;
let repository: string;
/** Set by a test that locks a directory, so teardown can unlock it first. */
let locked: string | undefined;

/** The paths `git worktree list` currently admits to. */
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

beforeEach(async () => {
	// git answers with real paths, so the test measures from one too.
	parent = await realpath(await mkdtemp(join(tmpdir(), "devhub-worktree-")));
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
	await rm(parent, { recursive: true, force: true });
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
		// The state a half-finished `git worktree remove` leaves: the record is
		// gone, the folder is not. git's list no longer mentions it; the folder
		// does, which is the whole reason the folder is what DevHub reads.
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
		// Nothing has happened: the refusal is the last check standing between
		// somebody and work they cannot get back.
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
		await runGit(command, ["switch", "--quiet", "--detach"], { cwd: path });
		await runGit(
			command,
			["commit", "--quiet", "--allow-empty", "--message", "loose"],
			{ cwd: path },
		);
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
		// Told of fewer than there are is not told of them.
		await runGit(
			command,
			["commit", "--quiet", "--allow-empty", "--message", "another"],
			{ cwd: path },
		);
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), path, true, {
				kind: "busy",
				count: 1,
			}),
		).rejects.toMatchObject({
			wire: { summary: expect.stringContaining("コミットが 2 件") },
		});
		expect(await listedWorktrees()).toContain(path);
		// Read before a task's cleanup stops anything (`readLeftovers`).
		const left = await readLeftovers({ git: command, root: path });
		expect(left.dirty).toBe(false);
		expect(left.left).toEqual([
			{
				root: path,
				reason: expect.stringContaining("どのブランチにもないコミット 2 件"),
			},
		]);
		// Those the person was told of are not left; one more, and all are said.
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
		await runGit(command, ["switch", "--quiet", "--detach"], { cwd: path });
		for (const message of ["one", "two"])
			await runGit(
				command,
				["commit", "--quiet", "--allow-empty", "--message", message],
				{ cwd: path },
			);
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
			// The word to discard is no answer about these.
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
			await runGit(command, ["switch", "--quiet", "--detach"], { cwd: path });
			await runGit(
				command,
				["commit", "--quiet", "--allow-empty", "--message", "loose"],
				{ cwd: path },
			);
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
		await runGit(command, ["switch", "--quiet", "--detach"], { cwd: path });
		await disposeWorktreeFolder(gitIn(command, repository), path, false);
		await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it(
		"fails, and deletes nothing, when the folder cannot be read",
		needs(lacksPermissions),
		async () => {
			// The bug this exists for: `stat` failing with EACCES used to read as
			// "the folder is already gone", so the disposal pruned git's record and
			// reported success, leaving a folder full of work that nothing in git
			// remembered.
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
		// What is left in it nothing can say: only the forced answer takes it.
		await expect(
			disposeWorktreeFolder(gitIn(command, repository), path, false),
		).rejects.toMatchObject({
			wire: { summary: expect.stringContaining("git の記録が消えていて") },
		});
		expect(await readFile(join(path, "scratch.txt"), "utf8")).toBe("unsaved\n");
		// git now refuses — it has no record to remove — and without the folder's
		// own claim the folder would stay there for ever.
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
		expect(left.dirty).toBe(true);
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
		// The fallback has none of `git worktree remove`'s protection, so this is
		// where it gets it: a folder that is not this repository's worktree is a
		// folder DevHub does not delete, whatever the close was asked to do.
		const stranger = join(parent, "stranger");
		await mkdir(stranger);
		await writeFile(join(stranger, "keep.txt"), "mine\n");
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
