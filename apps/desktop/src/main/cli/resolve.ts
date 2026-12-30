/**
 * Which workspace a path belongs to, answered from the path alone.
 *
 * Paths are canonical (`canonical.ts`) before they are compared: comparing
 * anything else is how two spellings of one folder become two workspaces.
 */

import { nearestHolding } from "../../model/pathWithin.js";
import { expandHome } from "../../model/homePath.js";
import { wholePath } from "../../model/pathNames.js";

/** Outside every Workspace, a command that needs one says this. */
export const OPEN_THE_FOLDER =
	"先に 'devhub <folder>' でフォルダを開いてください。";

/** Expanded, absolute and `realpath`ed. */
export type CanonicalPath = string;

/**
 * The open workspace a path belongs to: the deepest one, when they are nested.
 *
 * A Workspace on `/` is no answer for anything but `/`: it would be one for
 * every path of its machine, and this answer lets a `devhub` command run in the
 * Workspace's toolchain and a link open the file.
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
 * Expand a path as typed: `~` is ours to expand because the CLI may be called
 * from a script that passed it through unexpanded.
 *
 * Lexical only. `..` is left for `realpath` to settle, because a `..` that
 * crosses a symlink means something different before and after resolution.
 *
 * The `devhub` command expands an open's path by the same rule (`ExpandPath`,
 * `cli/devhub.go`); `cli/testdata/paths.jsonl` holds it to this.
 */
export function expandPath(raw: string, cwd: string, home: string): string {
	return wholePath(cwd, expandHome(raw, home));
}
