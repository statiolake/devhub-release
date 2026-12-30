/**
 * A Workspace of the Orchestrator's whose work is done: whether DevHub may
 * close it by itself (`main/orchestrator/autoClose.ts` does, by the clock).
 */

import { UNSAVED_FILES } from "./editorSession.js";
import type { WorkspaceRepository } from "./workspaceRepository.js";
import { firstOf } from "./cutText.js";
import type { WorkspaceId } from "./ids.js";
import { amongPersonsRows } from "./sidebarOrder.js";

/**
 * One moment's facts that others hold (its tasks' lane, git, its Editor, its
 * terminals), read for this check and dropped.
 */
export interface DoneWorkspace {
  readonly id: WorkspaceId;
  readonly label: string;
  readonly pinned: boolean;
  readonly personAgents: number;
  readonly managedAgents: number;
  /** An agent in it working, starting or awaiting an answer. */
  readonly busy: boolean;
  readonly unsaved: readonly string[];
  readonly programs: readonly string[];
  /** Its worktree, when it is one, as the last look saw it: `ahead` absent, no upstream to compare. */
  readonly worktree?: Pick<WorkspaceRepository, "branch" | "ahead">;
}

/** Why DevHub leaves it, and its worktree, alone. */
export const ON_PERSONS_SIDEBAR = "人のサイドバーにある";

/** Undefined: it is closed. */
export function tidyReason(workspace: DoneWorkspace): string | undefined {
  if (workspace.personAgents > 0) return "人のエージェントあり";
  if (workspace.pinned) return ON_PERSONS_SIDEBAR;
  if (workspace.busy) return "エージェントが動作中";
  if (workspace.unsaved.length > 0)
    return `エディタに${UNSAVED_FILES}あり（${firstOf(workspace.unsaved)}）`;
  if (workspace.programs.length > 0)
    return `ターミナルでプログラムが実行中（${firstOf(workspace.programs)}）`;
  return undefined;
}

export function onPersonsSide(workspace: DoneWorkspace): boolean {
  return amongPersonsRows(workspace.pinned, workspace.personAgents > 0);
}
