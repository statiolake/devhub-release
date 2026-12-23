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

/** `path` absolute (relative ones are from `root`), with `.` `..` and doubled `/` gone. */
export function normalisePath(root: string, path: string): string {
  const full = path.startsWith("/") ? path : `${root}/${path}`;
  const parts: string[] = [];
  for (const part of full.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** A folder as it is compared: without the slashes at its end. */
export function stripSlashes(path: string): string {
  return path.replace(/(?<=.)\/+$/su, "");
}
