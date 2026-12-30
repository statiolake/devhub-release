/**
 * Whether a path is in a folder: the one rule, for every process. Pure text, by
 * whole segments, case and all.
 *
 * Paths are as `realpath` or a listing gives them: no `.` or `..`, no slash at
 * the end. Nothing is settled here, because a `..` that crosses a symlink is
 * the file system's to say, and a boundary that guesses lets something in. A
 * folder that may have been written with a slash at its end is given through
 * `stripSlashes` (`pathNames.ts`); one that was not is found to hold nothing,
 * and so is `""`.
 */

import { goesUp, joinPath, stripSlashes } from "./pathNames.js";

/** `""` for the folder itself, `undefined` when `path` is not in it. */
export function pathBelow(path: string, folder: string): string | undefined {
  if (folder === "") return undefined;
  if (path === folder) return "";
  const start = folder === "/" ? "/" : `${folder}/`;
  return path.startsWith(start) ? path.slice(start.length) : undefined;
}

/**
 * As `path` is written from `folder`: `folder` itself, or a path elsewhere,
 * whole.
 */
export function pathFrom(path: string, folder: string): string {
  return pathBelow(path, folder) || path;
}

export function isWithin(path: string, folder: string): boolean {
  return pathBelow(path, folder) !== undefined;
}

/** What is under both is under the one below. */
export function overlap(a: string, b: string): boolean {
  return isWithin(a, b) || isWithin(b, a);
}

export function isBelow(path: string, folder: string): boolean {
  return path !== folder && isWithin(path, folder);
}

/**
 * Whether `path`, as somebody else wrote it, names something in the folder it
 * is from, wherever that is: relative, with no `..`, NUL or backslash, which
 * no file DevHub unpacks has. A link in the folder may still lead out: who
 * opens it asks the file system.
 */
export function staysInside(path: string): boolean {
  return (
    path !== "" &&
    !path.startsWith("/") &&
    !path.includes("\0") &&
    !path.includes("\\") &&
    !goesUp(path)
  );
}

/** `relative` is normalised. */
export function leadsOut(relative: string): boolean {
  return (
    relative === ".." || relative.startsWith("../") || relative.startsWith("/")
  );
}

/** Those none of the others holds, each once, in order. */
export function outermost(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)];
  return unique.filter(
    (path) =>
      !unique.some(
        (other) => other !== path && isBelow(path, stripSlashes(other)),
      ),
  );
}

/**
 * Where `path` is once `from` was moved to `to`; `undefined` when it was not in
 * `from`.
 */
export function pathMoved(
  path: string,
  from: string,
  to: string,
): string | undefined {
  const below = pathBelow(path, from);
  if (below === undefined) return undefined;
  return below === "" ? to : joinPath(to, below);
}

/**
 * The deepest of `folders` that holds `path`, the first of two as deep. Which
 * folders may answer at all is the caller's.
 */
export function nearestHolding<F>(
  path: string,
  folders: readonly F[],
  rootOf: (folder: F) => string,
): F | undefined {
  let best: { readonly folder: F; readonly depth: number } | undefined;
  for (const folder of folders) {
    const root = rootOf(folder);
    if (
      isWithin(path, root) &&
      (best === undefined || root.length > best.depth)
    )
      best = { folder, depth: root.length };
  }
  return best?.folder;
}
