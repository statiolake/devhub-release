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

/** A file's name cut where its extension starts, the dot with it: `["a.tar", ".gz"]`; `["", …]` never (`.env` has none). */
export function cutExtension(
  name: string,
): readonly [stem: string, extension: string] {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
}

/** The folder a path is in, a `/` after it aside: `a` of `a/b/`; `/` for a child of the root, nothing for a bare name. */
export function parentPath(path: string): string {
  const cut = stripSlashes(path).lastIndexOf("/");
  return cut === 0 ? "/" : path.slice(0, Math.max(cut, 0));
}

/** An absolute path and every folder above it, nearest first, `/` last. */
export function selfAndAncestors(path: string): readonly string[] {
  const out = [path];
  for (;;) {
    const at = out[out.length - 1]!;
    const up = parentPath(at);
    if (up === at) return out;
    out.push(up);
  }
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
  return tidyPath(wholePath(root, path));
}

/** `path` from `/`, a relative one being `root`'s, its `.` and `..` left as they are: after a link, where a `..` leads is the file system's to say. */
export const wholePath = (root: string, path: string): string =>
  path.startsWith("/") ? path : joinPath(root, path);

/** Whether `path` is a path from `/`, as a machine's file or folder is named: a NUL is in none. What must not be one asks `staysInside` or `leadsOut` (`pathWithin.ts`). */
export const isAbsolutePath = (path: string): boolean =>
  path.startsWith("/") && !path.includes("\0");

/** Whether a part of a path, between two `/`, is a name: not empty, `.` or `..`. */
export const isPartName = (part: string): boolean =>
  part !== "" && part !== "." && part !== "..";

/** Whether every part of `path` is a name: put after a folder, it is that many folders below it. */
export const isNamesOnly = (path: string): boolean =>
  path.split("/").every(isPartName);

/** Whether a part of `path` is `..`; a name that only holds two dots (`a..b`) is none. */
export const goesUp = (path: string): boolean => path.split("/").includes("..");

/** The same of a path from `/`, whether or not it says so. */
export function tidyPath(path: string): string {
  return `/${settled(path).parts.join("/")}`;
}

/**
 * The same of a path that is to say which folder it is; undefined for one that
 * says none: not absolute, with a NUL, or climbing above `/`, which nobody
 * writes of a folder they mean.
 */
export function placePath(path: string): string | undefined {
  if (!isAbsolutePath(path)) return undefined;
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

/** Whether a program is said by its path, as `execvp` reads it; else by a name, looked for on `PATH`. */
export function isByPath(program: string): boolean {
  return program.includes("/");
}

/** The folders a `PATH` names, in its order: an empty one, the current folder to some shells, is none of them. */
export function pathFolders(path: string | undefined): readonly string[] {
  return (path ?? "").split(":").filter((folder) => folder !== "");
}
