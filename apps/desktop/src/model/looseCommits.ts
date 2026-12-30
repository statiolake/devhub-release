/**
 * A worktree's commits no branch has go with it when it is removed, so only
 * whoever was told of them can let it go.
 */

import {
  type ResourceInspection,
  busyIfAny,
  busyCount,
} from "./closeInspection.js";
import type { TaskWorktree } from "./tasks.js";

/** That somebody was told go with a worktree. */
export type LooseTold = Exclude<ResourceInspection, { kind: "unknown" }>;

/** Told to the person deleting a task, of its worktree. */
export function looseTold({
  looseTold = 0,
}: Pick<TaskWorktree, "looseTold">): LooseTold {
  return busyIfAny(looseTold);
}

/**
 * Of a worktree's `commits` no branch has, as counted now, those that keep it:
 * all of them where there are more than whoever asked was `told` of, for
 * nothing says which are the new ones.
 *
 * Where there is no count, each asker answers for itself, and they differ: a
 * reading that failed keeps the worktree, but whoever was told that it failed
 * and went on is not refused for it (`refuseUntoldCommits`).
 */
export function looseBeyondTold(commits: number, told: LooseTold): number {
  return commits > busyCount(told) ? commits : 0;
}
