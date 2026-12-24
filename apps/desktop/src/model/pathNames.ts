/**
 * The words of a path, for every process: its last name, the folder it is
 * in, a name put in a folder; what is below one is `pathWithin.ts`. Pure
 * text, and POSIX: every machine DevHub runs on or reaches is. A page has no
 * `node:path`, and main's `basename` and `dirname` answer the same of an
 * absolute path, but for the name of `/`, which is itself here.
 */

/** The last name of a path, a `/` after it aside; the path itself when it has none (`/`). */
export function baseName(path: string): string {
  return (
    path
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? path
  );
}

/** The folder a path is in, a `/` after it aside: `a` of `a/b/`; `/` for a child of the root, nothing for a bare name. */
export function parentPath(path: string): string {
  const cut = stripSlashes(path).lastIndexOf("/");
  return cut === 0 ? "/" : path.slice(0, Math.max(cut, 0));
}

/** The path of `name` in `folder`. */
export function joinPath(folder: string, name: string): string {
  const at = stripSlashes(folder);
  return at === "/" ? `/${name}` : `${at}/${name}`;
}

/** The parts of a path once `.`, `..` and doubled `/` are gone, and whether a `..` of it climbs above where it starts. */
function settled(path: string): {
  readonly parts: readonly string[];
  readonly climbs: boolean;
} {
  const parts: string[] = [];
  let climbs = false;
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) climbs = true;
  }
  return { parts, climbs };
}

/**
 * `path` absolute (relative ones are from `root`), with `.` `..` and doubled
 * `/` gone. A `..` above `/` is `/`, as the file system has it: for a path
 * that is shown, or opened as it was typed. What is told apart, kept or
 * judged by a path takes `placePath`, or asks `climbsAboveRoot`.
 */
export function normalisePath(root: string, path: string): string {
  const full = path.startsWith("/") ? path : `${root}/${path}`;
  return `/${settled(full).parts.join("/")}`;
}

/**
 * The same of a path that is to say which folder it is; undefined for one that
 * says none: not absolute, with a NUL, or climbing above `/`, which nobody
 * writes of a folder they mean.
 */
export function placePath(path: string): string | undefined {
  if (!path.startsWith("/") || path.includes("\0")) return undefined;
  const { parts, climbs } = settled(path);
  return climbs ? undefined : `/${parts.join("/")}`;
}

/** Whether a `..` of an absolute `path` goes above `/`. */
export function climbsAboveRoot(path: string): boolean {
  return path.startsWith("/") && settled(path).climbs;
}

/** A folder as it is compared: without the slashes at its end. */
export function stripSlashes(path: string): string {
  return path.replace(/(?<=.)\/+$/su, "");
}
