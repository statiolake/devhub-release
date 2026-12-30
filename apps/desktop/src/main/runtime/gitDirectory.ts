/**
 * Where a checkout keeps `HEAD`: `.git`, or in a linked worktree, whose `.git`
 * is a file holding `gitdir: …`, the `<main>/.git/worktrees/<name>` that names.
 * The file is read rather than `git rev-parse --git-dir` run, which keeps this
 * off the process budget the watcher exists to cut.
 */

import { type ReadingMachine, readText } from "./wholeText.js";
import { join, resolve } from "node:path";
import { goneFailure } from "./followedFolder.js";
import { gitdirLink } from "../../model/gitdirLink.js";
import type { Runtime } from "./runtime.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/** A `.git` file naming a gitdir is a line, not a document. */
export const MAX_MARKER_BYTES = 4096;

export async function gitDirectoryOf(
	runtime: Pick<Runtime, "stat"> & ReadingMachine,
	worktree: string,
): Promise<string> {
	const dotGit = join(worktree, ".git");
	const kind = await runtime.stat(dotGit);
	if (kind === "directory") return dotGit;
	const text =
		kind === "absent"
			? undefined
			: await readText(runtime, dotGit, MAX_MARKER_BYTES);
	if (text === undefined) throw goneFailure(dotGit);
	const target = gitdirLink(text);
	if (target === undefined) {
		throw new Error(`${dotGit} is not a directory and does not name one`);
	}
	return isAbsolutePath(target) ? target : resolve(worktree, target);
}
