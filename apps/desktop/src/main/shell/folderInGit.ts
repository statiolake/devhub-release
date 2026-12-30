/**
 * Where a folder stands in git: one `git rev-parse`, and its answer read
 * strictly. Whoever asks runs it with the git and the environment its question
 * needs (`trust/folderIdentity.ts` crosses file systems, a dev container's
 * build asks the machine's own git), and decides what an answer that is none
 * means: a mount for a container is only left out, everything else refuses
 * (`notAsAsked`).
 *
 * `--path-format=absolute` needs `OLDEST_GIT`; an older git's answer is another
 * shape, and so is none: it is never worked around.
 */

import { splitLines } from "../../model/lineDiff.js";
import { type NamedFailure, workspaceFailure } from "../../model/failure.js";
import { machineCalled } from "../../model/machineName.js";
import type { Runtime } from "../runtime/runtime.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/**
 * The oldest git DevHub works with whole: it gives absolute paths
 * (`--path-format`), and takes settings in its environment (`gitGuard.ts`).
 */
export const OLDEST_GIT = "2.31";

export const UPDATE_GIT = `Git を ${OLDEST_GIT} 以降に更新してください。`;

export function notAsAsked(
	output: string,
	machine: Pick<Runtime, "id" | "names">,
	folder: string,
): NamedFailure {
	return workspaceFailure(
		`Git の答えから、フォルダがどのリポジトリにあるかが分かりませんでした。${machineCalled(machine.names, `の ${UPDATE_GIT}`)}`,
		`git rev-parse answered ${JSON.stringify(output)}, not the lines asked for with absolute paths; DevHub needs git ${OLDEST_GIT} or newer (${machine.id}: in ${folder})`,
	);
}

export interface FolderInGit {
	/** Its path inside the work tree, ending in `/`; empty at the top. */
	readonly prefix: string;
	/**
	 * Its work tree's git directory: `commonDir` itself in the main work
	 * tree, `<commonDir>/worktrees/<name>` in a linked one.
	 */
	readonly gitDir: string;
	/** What every work tree of the repository shares. */
	readonly commonDir: string;
}

export const isWorkTreeTop = (place: Pick<FolderInGit, "prefix">): boolean =>
	place.prefix === "";

export interface WorkTreePlace extends FolderInGit {
	readonly toplevel: string;
}

const PLACE = ["--show-prefix", "--git-dir", "--git-common-dir"] as const;

/** For a folder that must be in a work tree: it fails in a bare repository. */
export const WORK_TREE_ARGUMENTS: readonly string[] = [
	"rev-parse",
	"--path-format=absolute",
	...PLACE,
	"--show-toplevel",
];

/** For a folder that may be a bare repository. */
export const CHECKOUT_ARGUMENTS: readonly string[] = [
	"rev-parse",
	"--path-format=absolute",
	...PLACE,
	"--is-bare-repository",
];

/**
 * A folder's work tree alone, which every git answers alike, so that the
 * Sidebar has a folder's branch whatever its machine's git.
 */
export const TOP_ARGUMENTS: readonly string[] = [
	"rev-parse",
	"--show-prefix",
	"--show-toplevel",
];

export function readTopAnswer(
	output: string,
): Pick<WorkTreePlace, "prefix" | "toplevel"> | undefined {
	const [prefix, toplevel, ...more] = splitLines(output);
	return prefix === undefined ||
		toplevel === undefined ||
		!isAbsolutePath(toplevel) ||
		more.length > 0
		? undefined
		: { prefix, toplevel };
}

export function readWorkTreeAnswer(output: string): WorkTreePlace | undefined {
	const read = readPlace(output);
	return read === undefined || !isAbsolutePath(read.last)
		? undefined
		: { ...read.place, toplevel: read.last };
}

export function readCheckoutAnswer(
	output: string,
): (FolderInGit & { readonly bare: boolean }) | undefined {
	const read = readPlace(output);
	return read === undefined || !/^(?:true|false)$/u.test(read.last)
		? undefined
		: { ...read.place, bare: read.last === "true" };
}

/** A path may hold anything but a newline here: a line too many is no answer. */
function readPlace(
	output: string,
): { readonly place: FolderInGit; readonly last: string } | undefined {
	const [prefix, gitDir, commonDir, last, ...more] = splitLines(output);
	if (
		prefix === undefined ||
		gitDir === undefined ||
		!isAbsolutePath(gitDir) ||
		commonDir === undefined ||
		!isAbsolutePath(commonDir) ||
		last === undefined ||
		more.length > 0
	)
		return undefined;
	return { place: { prefix, gitDir, commonDir }, last };
}
