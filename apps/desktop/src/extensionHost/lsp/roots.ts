/**
 * Under which root a document's server runs (what its markers find on the way
 * up), and the key of a server that runs at one.
 */

import { meansAbsent } from "../../model/meansAbsent.js";
import { isRootMarkerGlob } from "../../model/languageServerTable.js";
import { existsSync, opendirSync, type Dir } from "node:fs";
import { dirname, join } from "node:path";

import { globOf, type Glob } from "./glob.js";

/**
 * The nearest ancestor of `path` holding one of `markers`, or `undefined`.
 * A glob marker (`isRootMarkerGlob`: `*.csproj`) is matched against each
 * directory's entries; a directory that cannot be listed holds none.
 */
export function rootOf(
  path: string,
  markers: readonly string[],
): string | undefined {
  if (markers.length === 0) return undefined;
  const names = markers.filter((marker) => !isRootMarkerGlob(marker));
  const globs = markers.filter(isRootMarkerGlob).map(globOf);
  let dir = dirname(path);
  for (;;) {
    if (names.some((marker) => existsSync(join(dir, marker)))) return dir;
    if (globs.length > 0 && holdsMatch(dir, globs)) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/**
 * Whether one of `dir`'s entries matches one of `globs`, read one entry at a
 * time and stopped at the first match: a directory on the way up can be
 * huge (a shared `/tmp`), and its whole listing is read only when nothing
 * in it matches. A directory missing or not to be read holds none.
 */
function holdsMatch(dir: string, globs: readonly Glob[]): boolean {
  let handle: Dir;
  try {
    handle = opendirSync(dir);
  } catch (failure: unknown) {
    if (unreadable(failure)) return false;
    throw failure;
  }
  try {
    for (
      let entry = handle.readSync();
      entry !== null;
      entry = handle.readSync()
    )
      if (globs.some((glob) => glob.test(entry!.name))) return true;
    return false;
  } catch (failure: unknown) {
    if (unreadable(failure)) return false;
    throw failure;
  } finally {
    handle.closeSync();
  }
}

function unreadable(failure: unknown): boolean {
  const code = (failure as NodeJS.ErrnoException).code;
  return meansAbsent(failure) || code === "EACCES" || code === "EPERM";
}

/** A server's key: its name, and its root where one runs at each. */
export function serverKey(name: string, root?: string): string {
  return root === undefined ? name : `${name}\0${root}`;
}

/** The name in a `serverKey`. */
export function nameOfServerKey(key: string): string {
  const end = key.indexOf("\0");
  return end < 0 ? key : key.slice(0, end);
}
