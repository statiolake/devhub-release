/**
 * A `machine` or `toolchain` part's seat belt (`docs/extensions.md`,
 * "Permissions, capabilities, the broker"): its `node` flags as Node's
 * permission arguments. Never `--allow-net`: Node 24 has none and ends on it.
 */

import { gitdirLink } from "../../model/gitdirLink.js";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  GIT_DIRECTORIES,
  type NodeFlags,
  type PlaceDirectories,
  placeWord,
} from "../../model/extensions/manifest.js";
import { outermost } from "../../model/pathWithin.js";

export interface PartPaths extends PlaceDirectories {
  /**
   * The host program's directory: a part runs it too, so it must be readable to
   * start.
   */
  readonly hostProgram: string;
  readonly git: readonly string[];
}

export function permissionArguments(
  node: NodeFlags,
  paths: PartPaths,
): string[] {
  const read = [
    paths.extension,
    paths.hostProgram,
    ...node.fs.read.flatMap((path) =>
      path === GIT_DIRECTORIES ? paths.git : [placeWord(path, paths)],
    ),
  ];
  // One flag per path, so a comma inside a path cannot split it, and the
  // outermost paths alone: Node (checked on 22.23) denies a directory granted
  // after a path inside it.
  return [
    "--permission",
    ...outermost(read).map((path) => `--allow-fs-read=${path}`),
    ...outermost(node.fs.write.map((path) => placeWord(path, paths))).map(
      (path) => `--allow-fs-write=${path}`,
    ),
    ...(node.exec.length > 0 ? ["--allow-child-process"] : []),
    ...(node.worker ? ["--allow-worker"] : []),
  ];
}

/**
 * The git directories of the repository `folder` is in, as `${git}` grants
 * them (`docs/extensions.md`, "What an extension is"). Read here, by the host:
 * the part could not read them without the grant.
 */
export function gitReadPaths(folder: string): string[] {
  let directory = resolve(folder);
  for (;;) {
    const dotGit = join(directory, ".git");
    const stats = statSync(dotGit, { throwIfNoEntry: false });
    if (stats?.isDirectory()) return [dotGit];
    if (stats?.isFile()) {
      const link = gitdirLink(readFileSync(dotGit, "utf8"));
      if (link === undefined) throw new Error(`${dotGit} names no gitdir`);
      const gitDirectory = resolve(directory, link);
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
