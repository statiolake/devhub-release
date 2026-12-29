/**
 * The worktrees DevHub removed, and the clone each was a worktree of.
 *
 * git forgets a worktree when it is removed, and a session's own record says
 * only the folder it ran in. A folder under DevHub's usual name for a
 * clone's worktrees (`worktreeSiblingPrefix`) still says whose it was, but
 * one named by its caller (`--worktree-name`) says nothing: its sessions
 * were listed under no clone once it was gone, neither as a worktree to make
 * again nor as one that cannot be. So the relation is written down when
 * DevHub removes the folder: the machine, the clone's main worktree, the
 * folder, and the branch it was on.
 *
 * Kept in `state.json` (`removed_worktrees`), newest first and bounded. The
 * same bargain as `recently_closed`: absent is none, an entry that does not
 * read is left out, and no version bump (an older DevHub drops the key and
 * loses only which clone a removed worktree's sessions are listed under).
 * A folder that exists again is simply one of git's worktrees: the listing
 * reads those first, so a record of it is never wrong, only unused.
 */

import { isWithin } from "./pathWithin.js";
import {
  notesOf,
  optional,
  record,
  storedMachineId,
  text,
  type ReadBy,
} from "./stateReading.js";
import { folderKey } from "./location.js";
import type { MachineId } from "./machineId.js";
import type { WorktreeOnBranch } from "./worktrees.js";

const removedWorktree = record({
  machine: storedMachineId,
  /** The clone's main worktree. */
  repository: text,
  /** The folder that was removed. */
  path: text,
  /** The branch it was on, when it was on one. */
  branch: optional(text),
});

export type RemovedWorktreeRecord = ReadBy<typeof removedWorktree>;

/** How many are remembered. The oldest is forgotten first. */
export const REMOVED_WORKTREES_LIMIT = 300;

/** `record` remembered: newest first, one per folder on a machine. */
export function rememberRemovedWorktree(
  list: readonly RemovedWorktreeRecord[],
  record: RemovedWorktreeRecord,
): RemovedWorktreeRecord[] {
  const key = folderKey(record.machine, record.path);
  return [
    record,
    ...list.filter((one) => folderKey(one.machine, one.path) !== key),
  ].slice(0, REMOVED_WORKTREES_LIMIT);
}

/** The removed worktrees of the clone at `repository` on `machine`. */
export function removedWorktreesOf(
  list: readonly RemovedWorktreeRecord[],
  machine: MachineId,
  repository: string,
): readonly WorktreeOnBranch[] {
  const key = folderKey(machine, repository);
  return list
    .filter((one) => folderKey(one.machine, one.repository) === key)
    .map((one) => ({
      path: one.path,
      ...(one.branch === undefined ? {} : { branch: one.branch }),
    }));
}

/**
 * The worktree DevHub removed that `folder` is (or is in) on `machine`, and
 * the clone it was of; undefined when DevHub removed none there.
 */
export function removedWorktreeAt(
  list: readonly RemovedWorktreeRecord[],
  machine: MachineId,
  folder: string,
): RemovedWorktreeRecord | undefined {
  return list.find(
    (one) => one.machine === machine && isWithin(folder, one.path),
  );
}

/** The state file's `removed_worktrees`. */
export const removedWorktrees = notesOf(
  removedWorktree,
  REMOVED_WORKTREES_LIMIT,
  "削除したワークツリー",
);
