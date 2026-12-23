/**
 * Where a folder stands in git, asked in one way: one `git rev-parse`, and
 * its answer read strictly. Whoever asks runs it with the git and the
 * environment its question needs (`trust/folderIdentity.ts` crosses file
 * systems, a dev container's build asks the machine's own git), and decides
 * for itself what an answer that is none means: the trust of a folder
 * refuses, a mount for a container is only left out.
 *
 * `--path-format=absolute` needs git 2.31 or newer; an older git's answer is
 * another shape, and so is none.
 */

/** Where a folder is, in the repository it is in. */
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

const PLACE = ["--show-prefix", "--git-dir", "--git-common-dir"] as const;

/** git's words for a folder that must be in a work tree: it fails in a bare repository. */
export const WORK_TREE_ARGUMENTS: readonly string[] = [
	"rev-parse",
	"--path-format=absolute",
	...PLACE,
	"--show-toplevel",
];

/** git's words for a folder that may be a bare repository. */
export const CHECKOUT_ARGUMENTS: readonly string[] = [
	"rev-parse",
	"--path-format=absolute",
	...PLACE,
	"--is-bare-repository",
];

/** The answer to `WORK_TREE_ARGUMENTS`; undefined for one of another shape. */
export function readWorkTreeAnswer(
	output: string,
): (FolderInGit & { readonly toplevel: string }) | undefined {
	const read = readPlace(output);
	return read === undefined || !read.last.startsWith("/")
		? undefined
		: { ...read.place, toplevel: read.last };
}

/** The answer to `CHECKOUT_ARGUMENTS`; undefined for one of another shape. */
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
	const [prefix, gitDir, commonDir, last, ...more] = output
		.replace(/\n$/u, "")
		.split("\n");
	if (
		prefix === undefined ||
		gitDir?.startsWith("/") !== true ||
		commonDir?.startsWith("/") !== true ||
		last === undefined ||
		more.length > 0
	)
		return undefined;
	return { place: { prefix, gitDir, commonDir }, last };
}
