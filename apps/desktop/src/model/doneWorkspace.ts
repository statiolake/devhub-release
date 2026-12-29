/**
 * A Workspace of the Orchestrator's whose work is done: whether DevHub may
 * close it by itself (`main/orchestrator/autoClose.ts` does, by the clock).
 */

import { UNSAVED_FILES } from "./editorSession.js";
import type { WorkspaceRepository } from "./workspaceRepository.js";
import { firstOf } from "./cutText.js";
import type { WorkspaceId } from "./ids.js";
import { amongPersonsRows } from "./sidebarOrder.js";

/** Apart from `Workspace`: one moment's facts about a done one that others hold (its tasks' lane, git, its Editor, its terminals), read for this check and dropped. */
export interface DoneWorkspace {
  readonly id: WorkspaceId;
  /** Its name on its row. */
  readonly label: string;
  /** The person opened it (`pinned`): among their rows whatever is in it. */
  readonly pinned: boolean;
  /** The person's own agents in it. */
  readonly personAgents: number;
  /** The orchestrator's agents in it. */
  readonly managedAgents: number;
  /** An agent in it working, starting or awaiting an answer. */
  readonly busy: boolean;
  /** The files changed in its Editor and not saved, by name. */
  readonly unsaved: readonly string[];
  /** The programs running in the terminals the person opened in it, by name. */
  readonly programs: readonly string[];
  /** Its worktree, when it is one, as the last look saw it: `ahead` absent, no upstream to compare. */
  readonly worktree?: Pick<WorkspaceRepository, "branch" | "ahead">;
}

/** That a Workspace is among the person's own rows: why DevHub leaves it, and its worktree, alone. */
export const ON_PERSONS_SIDEBAR = "人のサイドバーにある";

/** Why a done Workspace is not closed by itself; undefined: it is closed. */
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

/** Among the person's rows too (`amongPersonsRows`): theirs, never closed here. */
export function onPersonsSide(workspace: DoneWorkspace): boolean {
  return amongPersonsRows(workspace.pinned, workspace.personAgents > 0);
}
