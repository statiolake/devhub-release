/**
 * The worktrees DevHub removed, and the clone each was a worktree of. Why they
 * are kept: `docs/agent-gui.md`, "Resuming an earlier session".
 *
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
  path: text,
  /** Absent: it was on none. */
  branch: optional(text),
});

export type RemovedWorktreeRecord = ReadBy<typeof removedWorktree>;

export const REMOVED_WORKTREES_LIMIT = 300;

/** One per folder on a machine. */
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

/** The one that `folder` is, or is in. */
export function removedWorktreeAt(
  list: readonly RemovedWorktreeRecord[],
  machine: MachineId,
  folder: string,
): RemovedWorktreeRecord | undefined {
  return list.find(
    (one) => one.machine === machine && isWithin(folder, one.path),
  );
}

export const removedWorktrees = notesOf(
  removedWorktree,
  REMOVED_WORKTREES_LIMIT,
  "削除したワークツリー",
);
