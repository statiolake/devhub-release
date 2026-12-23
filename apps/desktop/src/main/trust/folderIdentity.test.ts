import {
	link,
	mkdir,
	mkdtemp,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localRuntime } from "../runtime/registry.js";
import { runGit, type GitCommand } from "../shell/git.js";
import {
	placeFrom,
	readFolderIdentity,
	readWorkTree,
} from "./folderIdentity.js";
import type { Runtime } from "../runtime/runtime.js";
import { trustUnitOf } from "./folderTrust.js";
import { THIS_MACHINE } from "../../model/machineId.js";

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

describe("readFolderIdentity, against a real git", () => {
	let parent: string;
	let app: string;
	beforeAll(async () => {
		parent = await realpath(await mkdtemp(join(tmpdir(), "devhub-trust-")));
		app = join(parent, "app");
		await mkdir(join(app, "sub", "deep"), { recursive: true });
		await mkdir(join(app, "scratch"));
		await writeFile(join(app, "sub", "deep", "file"), "x");
		await runGit(command, ["init", "-q", "-b", "main"], { cwd: app });
		await runGit(command, ["add", "sub"], { cwd: app });
		await runGit(command, ["commit", "-q", "-m", "first"], { cwd: app });
		await runGit(command, ["worktree", "add", "-q", join(parent, "wt")], {
			cwd: app,
		});
		await mkdir(join(parent, "plain"));
		await symlink(app, join(parent, "link"));
		await mkdir(join(parent, "unborn", "inner"), { recursive: true });
		await runGit(command, ["init", "-q"], { cwd: join(parent, "unborn") });
	});
	afterAll(() => rm(parent, { recursive: true, force: true }));

	const unitOf = async (folder: string) =>
		trustUnitOf(
			THIS_MACHINE,
			folder,
			await readFolderIdentity(command, folder),
		);

	it("gives the main worktree, its committed subfolders, a linked worktree and a symlinked path one identity", async () => {
		const repository = {
			kind: "repository",
			machine: THIS_MACHINE,
			commonDir: join(app, ".git"),
			worktree: app,
		};
		for (const folder of [
			app,
			join(app, "sub"),
			join(app, "sub", "deep"),
			join(parent, "wt"),
			join(parent, "wt", "sub"),
			join(parent, "link", "sub"),
		]) {
			expect(await unitOf(folder)).toEqual(repository);
		}
	});

	it("tells the main worktree from a linked one", async () => {
		const main = await readFolderIdentity(command, app);
		const linked = await readFolderIdentity(command, join(parent, "wt"));
		expect(main).toMatchObject({ top: true });
		expect(main.kind === "repository" && main.gitDir === main.commonDir).toBe(
			true,
		);
		expect(
			linked.kind === "repository" && linked.gitDir !== linked.commonDir,
		).toBe(true);
	});

	it("asks about an uncommitted folder, one in a repository with no commit, and one in no repository as themselves", async () => {
		expect(await unitOf(join(app, "scratch"))).toMatchObject({
			kind: "folder",
			reason: "untracked",
		});
		expect(await unitOf(join(parent, "unborn", "inner"))).toMatchObject({
			kind: "folder",
			reason: "untracked",
		});
		expect(await unitOf(join(parent, "plain"))).toMatchObject({
			kind: "folder",
			reason: "not-a-repository",
		});
	});

	it("answers git-unavailable without git", async () => {
		expect(await readFolderIdentity(undefined, app)).toEqual({
			kind: "none",
			reason: "git-unavailable",
		});
	});

	it("tells a submodule as its own repository, its git directory pointing back by core.worktree", async () => {
		const library = join(parent, "library");
		await mkdir(library);
		await writeFile(join(library, "file"), "x");
		await runGit(command, ["init", "-q", "-b", "main"], { cwd: library });
		await runGit(command, ["add", "file"], { cwd: library });
		await runGit(command, ["commit", "-q", "-m", "first"], { cwd: library });
		const superproject = join(parent, "super");
		await mkdir(superproject);
		await runGit(command, ["init", "-q", "-b", "main"], { cwd: superproject });
		await runGit(
			command,
			[
				"-c",
				"protocol.file.allow=always",
				"submodule",
				"add",
				"-q",
				library,
				"mod",
			],
			{ cwd: superproject },
		);
		expect(await unitOf(join(superproject, "mod"))).toEqual({
			kind: "repository",
			machine: THIS_MACHINE,
			commonDir: join(superproject, ".git", "modules", "mod"),
			worktree: join(superproject, ".git", "modules", "mod"),
		});
		expect(await readWorkTree(command, join(superproject, "mod"))).toEqual({
			kind: "repository",
			commonDir: join(superproject, ".git", "modules", "mod"),
			toplevel: join(superproject, "mod"),
		});
	});

	it("cannot tell a folder whose .git names another repository's git directory, main or linked", async () => {
		const forged = join(parent, "forged");
		await mkdir(forged);
		await writeFile(join(forged, ".git"), `gitdir: ${join(app, ".git")}\n`);
		await expect(readFolderIdentity(command, forged)).rejects.toThrow(
			/which is not its own \(it has no core\.worktree; /u,
		);
		await expect(readWorkTree(command, forged)).rejects.toThrow(
			/which is not its own/u,
		);
		// A .git naming a git directory that does point back (a
		// submodule's), from a folder elsewhere: not that submodule.
		const borrowed = join(parent, "borrowed");
		await mkdir(join(borrowed, "sub"), { recursive: true });
		await writeFile(
			join(borrowed, ".git"),
			`gitdir: ${join(parent, "super", ".git", "modules", "mod")}\n`,
		);
		for (const folder of [borrowed, join(borrowed, "sub")]) {
			await expect(readFolderIdentity(command, folder)).rejects.toThrow(
				/is not in that work tree/u,
			);
			await expect(readWorkTree(command, folder)).rejects.toThrow(
				/is not in that work tree/u,
			);
		}
		// A .git that is a link to a trusted work tree's .git, a main
		// one's directory or a linked one's file.
		for (const [name, target] of [
			["linked-main", join(app, ".git")],
			["linked-linked", join(parent, "wt", ".git")],
		] as const) {
			const folder = join(parent, name);
			await mkdir(folder);
			await symlink(target, join(folder, ".git"));
			await expect(readFolderIdentity(command, folder)).rejects.toThrow(
				/its \.git is a symbolic link/u,
			);
			await expect(readWorkTree(command, folder)).rejects.toThrow(
				/its \.git is a symbolic link/u,
			);
		}
		// A hard link of a linked work tree's .git file: the same file.
		const hard = join(parent, "hard-linked");
		await mkdir(hard);
		await link(join(parent, "wt", ".git"), join(hard, ".git"));
		await expect(readFolderIdentity(command, hard)).rejects.toThrow(
			/its gitdir file names /u,
		);
		await expect(readWorkTree(command, hard)).rejects.toThrow(
			/its gitdir file names /u,
		);
		const linked = join(parent, "forged-linked");
		await mkdir(linked);
		await writeFile(
			join(linked, ".git"),
			`gitdir: ${join(app, ".git", "worktrees", "wt")}\n`,
		);
		await expect(readFolderIdentity(command, linked)).rejects.toThrow(
			/which is not its own \(its gitdir file names /u,
		);
		await expect(readWorkTree(command, linked)).rejects.toThrow(
			/which is not its own/u,
		);
	});

	it("cannot tell a --separate-git-dir repository until its core.worktree names it, and says how", async () => {
		const separate = join(parent, "separate");
		const gitDir = join(parent, "separate-git");
		await runGit(command, [
			"init",
			"-q",
			"--separate-git-dir",
			gitDir,
			separate,
		]);
		await expect(readWorkTree(command, separate)).rejects.toThrow(
			`it has no core.worktree; if it is ${separate}'s own, made with --separate-git-dir, git --git-dir=${gitDir} config core.worktree ${separate} lets it be told`,
		);
		await runGit(command, [
			`--git-dir=${gitDir}`,
			"config",
			"core.worktree",
			separate,
		]);
		expect(await readWorkTree(command, separate)).toMatchObject({
			kind: "repository",
			toplevel: separate,
		});
	});

	it("cannot tell a .git that does not read, a bare repository or a folder inside .git: only no repository at all is none", async () => {
		const broken = join(parent, "broken");
		await mkdir(broken);
		await writeFile(join(broken, ".git"), "gitdir: /nonexistent\n");
		// Git's words for it: older gits name the gitdir it points at, newer
		// ones (2.56) the .git file that points at it.
		await expect(readFolderIdentity(command, broken)).rejects.toThrow(
			/not a git repository: \/nonexistent|gitfile does not point to a valid repository: \S*\/broken\/\.git/u,
		);
		await expect(readWorkTree(command, join(app, ".git"))).rejects.toThrow(
			/must be run in a work tree/u,
		);
		const bare = join(parent, "bare.git");
		await runGit(command, ["init", "-q", "--bare", bare]);
		await expect(readWorkTree(command, bare)).rejects.toThrow(
			/must be run in a work tree/u,
		);
		await expect(readFolderIdentity(command, bare)).rejects.toThrow(
			/must be run in a work tree/u,
		);
		expect(await readWorkTree(command, join(parent, "plain"))).toEqual({
			kind: "none",
			reason: "not-a-repository",
		});
	});

	it("is not led to another repository by GIT_DIR in the machine's environment", async () => {
		const base = localRuntime();
		const runtime = new Proxy(base, {
			get(target, property) {
				if (property === "environment")
					return async () => ({
						...(await target.environment()),
						GIT_DIR: join(app, ".git"),
						GIT_WORK_TREE: app,
					});
				const value: unknown = Reflect.get(target, property);
				return typeof value === "function" ? value.bind(target) : value;
			},
		}) as Runtime;
		const led = { ...command, runtime };
		expect(await readFolderIdentity(led, join(parent, "plain"))).toEqual({
			kind: "none",
			reason: "not-a-repository",
		});
		expect(await readWorkTree(led, join(parent, "plain"))).toEqual({
			kind: "none",
			reason: "not-a-repository",
		});
	});

	it("refuses an answer that is not four absolute lines (a git older than 2.31)", () => {
		expect(() =>
			placeFrom("--path-format=absolute\n\n.git\n.git\n/x\n", "/x"),
		).toThrow(/git 2\.31 or newer/);
	});
});
