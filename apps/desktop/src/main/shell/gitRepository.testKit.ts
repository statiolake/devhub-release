import { GIT_ENVIRONMENT } from "../../model/git.testKit.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach } from "vitest";
import { localRuntime } from "../runtime/registry.js";
import { runGit, type GitCommand, type GitTrust } from "./git.js";
import type { Runtime } from "../runtime/runtime.js";
import { makeTempDir } from "../../model/temp.testKit.js";

/** The git these tests run: nobody's own identity, configuration or hooks. */
export const command: GitCommand = {
	runtime: localRuntime(),
	git: "git",
	addedEnvironment: GIT_ENVIRONMENT,
};

/** The git found on `runtime`, for a test that runs none. */
export const aGitCommand = (runtime: Runtime): GitCommand => ({
	runtime,
	git: "git",
});

/** The person has trusted every folder. */
export const TRUSTING: GitTrust = {
	trusted: () => Promise.resolve(true),
	held: () => undefined,
};

export const ISSUE_128 = { kind: "issue", number: 128 } as const;

export let parent: string;
/** A repository in it, `widget`, with one commit on `main`. */
export let repository: string;

/**
 * Each test of this file gets its own `parent` and `repository`, removed after
 * it.
 */
export function eachWithARepository(): void {
	beforeEach(async () => {
		// git answers with real paths, and on a Mac `/tmp` is a symlink.
		parent = makeTempDir("devhub-git-");
		repository = join(parent, "widget");
		await mkdir(repository);
		await runGit(command, ["init", "-b", "main", repository]);
		await writeFile(join(repository, "README"), "widget\n");
		await runGit(command, ["add", "README"], { cwd: repository });
		await runGit(command, ["commit", "-m", "first"], { cwd: repository });
	});
}

/** A bare `origin` this clone fetched, its default `main`, with `branches` on it that are not here; its path. */
export async function originWith(...branches: readonly string[]) {
	const origin = join(parent, "origin.git");
	const cwd = repository;
	await runGit(command, ["init", "--bare", "-b", "main", origin]);
	await runGit(command, ["remote", "add", "origin", origin], { cwd });
	await runGit(
		command,
		["push", "origin", "main", ...branches.map((one) => `main:${one}`)],
		{ cwd },
	);
	await runGit(command, ["fetch", "origin"], { cwd });
	return origin;
}
