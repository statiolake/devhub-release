/**
 * The words of a path, for every process; what is below one is
 * `pathWithin.ts`'s. Pure text, and POSIX: every machine DevHub runs on or
 * reaches is. A page has no `node:path`, and main's `basename` and `dirname`
 * answer the same of an absolute path, but for the name of `/`, which is itself
 * here.
 */

/** A `/` after it aside; the path itself when it has none (`/`). */
export function baseName(path: string): string {
  return (
    path
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? path
  );
}

/** The dot goes with the extension: `["a.tar", ".gz"]`. `.env` has none. */
export function cutExtension(
  name: string,
): readonly [stem: string, extension: string] {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
}

/**
 * A `/` after it aside: `a` of `a/b/`; `/` for a child of the root, nothing for
 * a bare name.
 */
export function parentPath(path: string): string {
  const cut = stripSlashes(path).lastIndexOf("/");
  return cut === 0 ? "/" : path.slice(0, Math.max(cut, 0));
}

/** Nearest first, `/` last. */
export function selfAndAncestors(path: string): readonly string[] {
  const out = [path];
  for (;;) {
    const at = out[out.length - 1]!;
    const up = parentPath(at);
    if (up === at) return out;
    out.push(up);
  }
}

export function joinPath(folder: string, name: string): string {
  const at = stripSlashes(folder);
  return at === "/" ? `/${name}` : `${at}/${name}`;
}

/** `climbs`: a `..` of it goes above where it starts. */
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
 * A relative `path` is from `root`. A `..` above `/` is `/`, as the file system
 * has it: for a path that is shown, or opened as it was typed. What is told
 * apart, kept or judged by a path takes `placePath`, or asks `climbsAboveRoot`.
 */
export function normalisePath(root: string, path: string): string {
  return tidyPath(wholePath(root, path));
}

/**
 * A relative one is `root`'s, its `.` and `..` left as they are: after a link,
 * where a `..` leads is the file system's to say.
 */
export const wholePath = (root: string, path: string): string =>
  path.startsWith("/") ? path : joinPath(root, path);

/**
 * As a machine's file or folder is named: a NUL is in none. What must not be
 * one asks `staysInside` or `leadsOut` (`pathWithin.ts`).
 */
export const isAbsolutePath = (path: string): boolean =>
  path.startsWith("/") && !path.includes("\0");

/** A part is what stands between two `/`. */
export const isPartName = (part: string): boolean =>
  part !== "" && part !== "." && part !== "..";

/** Put after a folder, it is that many folders below it. */
export const isNamesOnly = (path: string): boolean =>
  path.split("/").every(isPartName);

/** A name that only holds two dots (`a..b`) does not. */
export const goesUp = (path: string): boolean => path.split("/").includes("..");

/** `normalisePath` of a path from `/`, whether or not it says so. */
export function tidyPath(path: string): string {
  return `/${settled(path).parts.join("/")}`;
}

/**
 * `normalisePath` of a path that is to say which folder it is; undefined for
 * one that says none: not absolute, with a NUL, or climbing above `/`, which
 * nobody writes of a folder they mean.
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

/** A folder as it is compared. */
export function stripSlashes(path: string): string {
  return path.replace(/(?<=.)\/+$/su, "");
}

/**
 * Whether a program is said by its path, as `execvp` reads it; else it is a
 * name, looked for on `PATH`.
 */
export function isByPath(program: string): boolean {
  return program.includes("/");
}

/**
 * In its order. An empty one, the current folder to some shells, is none of
 * them.
 */
export function pathFolders(path: string | undefined): readonly string[] {
  return (path ?? "").split(":").filter((folder) => folder !== "");
}
