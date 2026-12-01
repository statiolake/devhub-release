/**
 * A `machine` or `toolchain` part's seat belt (`docs/editor-extensions.md`,
 * "Permissions"): its `node` flags as Node's permission arguments.
 *
 * - `--permission`, always;
 * - `--allow-fs-read`: the extension's directory, the host program's
 *   directory (the part's process is the host program run with `--part`,
 *   so its entry point must be readable to start), and the part's `fs.read`,
 *   `${git}` there being `gitReadPaths` of the folder;
 * - `--allow-fs-write`: its `fs.write`;
 * - `--allow-child-process` when `exec` is not empty;
 * - `--allow-worker` when it declares `worker`.
 *
 * One flag per path: Node takes a flag repeated (checked on Node 22 and on
 * Electron 43's Node 24), and a comma inside a path cannot split it; a path
 * inside another granted one is left out (`outermost`). Never
 * `--allow-net`: Node 24 has none and ends on it (XN).
 */

import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  GIT_DIRECTORIES,
  type NodeFlags,
} from "../../ipc/extensionManifest.js";

export interface PartPaths {
  /** The extension's unpacked directory in the part's place. */
  readonly extension: string;
  /** The Workspace's folder in the part's place. */
  readonly root: string;
  /** The directory of the host program (`host.js`). */
  readonly hostProgram: string;
  /** What `${git}` grants: `gitReadPaths(root)`. */
  readonly git: readonly string[];
}

/** `${root}` and `${extension}` in a declared path, filled in. */
export function placePath(path: string, paths: PartPaths): string {
  return path
    .replaceAll("${root}", paths.root)
    .replaceAll("${extension}", paths.extension);
}

export function permissionArguments(
  node: NodeFlags,
  paths: PartPaths,
): string[] {
  const read = [
    paths.extension,
    paths.hostProgram,
    ...node.fs.read.flatMap((path) =>
      path === GIT_DIRECTORIES ? paths.git : [placePath(path, paths)],
    ),
  ];
  return [
    "--permission",
    ...outermost(read).map((path) => `--allow-fs-read=${path}`),
    ...outermost(node.fs.write.map((path) => placePath(path, paths))).map(
      (path) => `--allow-fs-write=${path}`,
    ),
    ...(node.exec.length > 0 ? ["--allow-child-process"] : []),
    ...(node.worker ? ["--allow-worker"] : []),
  ];
}

/**
 * The paths none of the others holds, in order. A path inside another
 * adds nothing, and Node (checked on 22.23) denies a directory granted
 * after a path inside it: with `--allow-fs-read=/a/.git/x` before
 * `--allow-fs-read=/a/.git`, `/a/.git` itself cannot be listed.
 */
export function outermost(paths: readonly string[]): string[] {
  const inside = (path: string, other: string) =>
    path.startsWith(other.endsWith("/") ? other : `${other}/`);
  const unique = [...new Set(paths)];
  return unique.filter(
    (path) => !unique.some((other) => other !== path && inside(path, other)),
  );
}

/**
 * The git directories of the repository `folder` is in, as `${git}`
 * grants them: the `.git` found from the folder upwards (a directory, or a
 * linked worktree's file), the git directory that file names, and the
 * common directory (`commondir`) holding a linked worktree's branches and
 * packed refs. Read here, by the host, before the part starts: the part
 * could not read them without the grant. None outside a repository.
 */
export function gitReadPaths(folder: string): string[] {
  let directory = resolve(folder);
  for (;;) {
    const dotGit = join(directory, ".git");
    const stats = statSync(dotGit, { throwIfNoEntry: false });
    if (stats?.isDirectory()) return [dotGit];
    if (stats?.isFile()) {
      const line = /^gitdir: (.+)$/mu.exec(readFileSync(dotGit, "utf8"));
      if (!line?.[1]) throw new Error(`${dotGit} names no gitdir`);
      const gitDirectory = resolve(directory, line[1].trim());
      const commondir = join(gitDirectory, "commondir");
      // Only a linked worktree's git directory has one (not a
      // `--separate-git-dir` repository's).
      const common = statSync(commondir, { throwIfNoEntry: false })
        ? [resolve(gitDirectory, readFileSync(commondir, "utf8").trim())]
        : [];
      return [...new Set([dotGit, gitDirectory, ...common])];
    }
    const parent = dirname(directory);
    if (parent === directory) return [];
    directory = parent;
  }
}
