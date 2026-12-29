/**
 * Which workspace a path belongs to.
 *
 * DevHub deliberately does not do what `code` does. `code <file>` opens the
 * file in the *last focused window*, which means the same command lands
 * somewhere different depending on where you happened to click a minute ago.
 * DevHub answers from the path alone: a file belongs to the open workspace
 * whose root is its nearest ancestor, and to the Scratch editor when no open
 * workspace contains it. The same rule decides which workspace an `--agent`
 * request joins, walking up from the current directory instead of from a file.
 *
 * Everything here is pure: paths in, an answer out. Canonicalisation (`~`,
 * relative paths, symlinks) happens before these functions are called, because
 * that is the part that needs the filesystem, and comparing anything but
 * canonical paths is how two spellings of one folder become two workspaces.
 */

import { nearestHolding } from "../../model/pathWithin.js";
import { expandHome } from "../../model/homePath.js";
import { wholePath } from "../../model/pathNames.js";

/** What a command that needs a Workspace says when run outside every one. */
export const OPEN_THE_FOLDER =
	"先に 'devhub <folder>' でフォルダを開いてください。";

/** A path that has already been expanded, made absolute and realpath'd. */
export type CanonicalPath = string;

/**
 * The open workspace a path belongs to, or `undefined` for the Scratch editor.
 *
 * When workspaces are nested the deepest one wins: it is the one whose root is
 * the *nearest* ancestor, which is what walking up from the path finds first.
 *
 * A Workspace on `/` is no answer for anything but `/`: it would be one for
 * every path of its machine, and this answer lets a `devhub` command run in
 * the Workspace's toolchain and a link open the file.
 */
export function workspaceRootFor(
	path: CanonicalPath,
	roots: readonly CanonicalPath[],
): CanonicalPath | undefined {
	return nearestHolding(
		path,
		roots.filter((root) => root !== "/" || path === root),
		(root) => root,
	);
}

/**
 * Expand a path the way a shell would not: `~` is ours to expand because the
 * CLI may be called from a script that passed it through unexpanded, and a
 * relative path is resolved against the caller's directory rather than the
 * app's, which is somewhere else entirely.
 *
 * This is lexical only. `..` is left for `realpath` to settle, because a `..`
 * that crosses a symlink means something different before and after resolution.
 *
 * The `devhub` command expands an open's path by the same rule
 * (`ExpandPath`, `cli/devhub.go`); `cli/testdata/paths.jsonl` holds it to this.
 */
export function expandPath(raw: string, cwd: string, home: string): string {
	return wholePath(cwd, expandHome(raw, home));
}
