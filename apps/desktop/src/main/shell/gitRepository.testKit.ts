/** A real repository for each test, and the git the tests ask it with. */

import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { localRuntime } from "../runtime/registry.js";
import { runGit, type GitCommand, type GitTrust } from "./git.js";

/** The git these tests run: nobody's own identity, configuration or hooks. */
export const command: GitCommand = {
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

/** The person has trusted every folder. */
export const TRUSTING: GitTrust = {
	trusted: () => Promise.resolve(true),
	held: () => undefined,
};

/** This test's own directory. */
export let parent: string;
/** A repository in it, `widget`, with one commit on `main`. */
export let repository: string;

/** Each test of this file is given a repository of its own (`parent`, `repository`), removed after it. */
export function eachWithARepository(): void {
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
}
