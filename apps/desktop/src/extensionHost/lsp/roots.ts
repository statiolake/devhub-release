import { isDenied } from "../../model/isMissing.js";
import { meansAbsent } from "../../model/meansAbsent.js";
import { isGlob } from "../../model/languageServerTable.js";
import { existsSync, opendirSync, type Dir } from "node:fs";
import { dirname, join } from "node:path";

import { globOf, type Glob } from "./glob.js";

export function rootOf(
  path: string,
  markers: readonly string[],
): string | undefined {
  if (markers.length === 0) return undefined;
  const names = markers.filter((marker) => !isGlob(marker));
  const globs = markers.filter(isGlob).map(globOf);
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
 * Read one entry at a time and stopped at the first match: a directory on the
 * way up can be huge (a shared `/tmp`). A directory missing or not to be read
 * holds none.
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
  return meansAbsent(failure) || isDenied(failure);
}

export function serverKey(name: string, root?: string): string {
  return root === undefined ? name : `${name}\0${root}`;
}
