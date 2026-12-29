/**
 * Where a server's program is found (`docs/language-servers.md`): by name on
 * the host's `PATH`, in its absolute folders alone, and the `PATH` the server
 * itself is given, which holds no other.
 */

import { isRunnable } from "../../main/runtime/runnable.js";
import { delimiter, join } from "node:path";
import {
  isAbsolutePath,
  isByPath,
  pathFolders,
} from "../../model/pathNames.js";

export type ServerProgram =
  | { readonly kind: "found"; readonly path: string }
  | { readonly kind: "missing"; readonly searched: readonly string[] };

/**
 * `PATH`'s absolute folders alone: `.` or `node_modules/.bin` would be
 * wherever the server starts, a repository's folder.
 */
function absoluteFolders(env: NodeJS.ProcessEnv): string[] {
  return pathFolders(env["PATH"]).filter(isAbsolutePath);
}

/** A program by name on `PATH`, or a path as it is. */
export function resolveProgram(
  name: string,
  env: NodeJS.ProcessEnv,
): ServerProgram {
  if (isByPath(name)) return { kind: "found", path: name };
  const searched = absoluteFolders(env);
  for (const dir of searched) {
    const path = join(dir, name);
    if (isRunnable(path)) return { kind: "found", path };
  }
  return { kind: "missing", searched };
}

/** A server's `PATH` when none of the one it would have is absolute. */
export const FALLBACK_PATH = "/usr/bin:/bin";

/**
 * `env` with its `PATH` holding only absolute folders: a server's own
 * `#!/usr/bin/env node`, or a program it runs by name, would otherwise find
 * one in `.` or `node_modules/.bin` of the folder it runs in. One with
 * none left, or none at all, is `FALLBACK_PATH`, not an empty one (which
 * some shells and `execvp` read as the current folder). Applied to the
 * environment as spawned, after the wire's and a `resolveLaunch`'s.
 */
export function absolutePath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = absoluteFolders(env).join(delimiter);
  return { ...env, PATH: kept === "" ? FALLBACK_PATH : kept };
}
