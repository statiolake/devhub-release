/** Paths from the home folder, `~`: which are, and what one is. Pure. */

import { joinPath, stripSlashes, isAbsolutePath } from "./pathNames.js";

/** What `isAbsoluteOrBelowHome` takes, in words. */
export const ABSOLUTE_OR_BELOW_HOME_WORDS = "絶対パス、または ~/ で始まるパス";

/** What `isHomeOrAbsolutePath` takes, in words. */
export const HOME_OR_ABSOLUTE_WORDS = `${ABSOLUTE_OR_BELOW_HOME_WORDS}（または ~ だけ）`;

/** An absolute path, `~`, or one starting with `~/`: what a folder's setting takes. */
export function isHomeOrAbsolutePath(path: string): boolean {
  return isAbsolutePath(path) || (isHomePath(path) && !path.includes("\0"));
}

/** Whether `path` starts at the home folder: `~`, or `~/` and more. */
export function isHomePath(path: string): boolean {
  return path === "~" || (isBelowHome(path) && !path.includes("\0"));
}

/** Whether `path` is written as one below the home folder (`~/x`), never the folder itself. */
export function isBelowHome(path: string): boolean {
  return path.startsWith("~/");
}

/**
 * An absolute path or one below the home folder: what names one file, or a
 * folder that `~` alone is too much for (all of the home folder).
 */
export function isAbsoluteOrBelowHome(path: string): boolean {
  return isAbsolutePath(path) || (isBelowHome(path) && !path.includes("\0"));
}

/**
 * `path` with its `~` made `home`, the home folder of the machine the path is
 * on; any other path as it is.
 */
export function expandHome(path: string, home: string): string {
  if (path === "~") return stripSlashes(home);
  return isHomePath(path) ? joinPath(home, path.slice(2)) : path;
}
