import {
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
import { identityFrom, readFolderIdentity } from "./folderIdentity.js";
import { trustUnitOf } from "./folderTrust.js";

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
		trustUnitOf("local", folder, await readFolderIdentity(command, folder));

	it("gives the main worktree, its committed subfolders, a linked worktree and a symlinked path one identity", async () => {
		const repository = {
			kind: "repository",
			machine: "local",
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

	it("refuses an answer that is not four absolute lines (a git older than 2.31)", async () => {
		await expect(
			identityFrom("--path-format=absolute\n\n.git\n.git\n/x\n", "/x", () =>
				Promise.resolve(true),
			),
		).rejects.toThrow(/git 2\.31 or newer/);
	});
});
