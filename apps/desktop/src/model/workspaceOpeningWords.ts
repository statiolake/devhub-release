/**
 * What a Workspace that is not open says about it, on its row, in the panes
 * of its Agents and in the content area: one set of words for the one state
 * (`WorkspaceState`). What its machine does meanwhile is the machine's to say
 * (`machineSilence.ts`), and is said before this.
 */

import type { WorktreeStep } from "./workspace.js";

/** The wait, where it stands alone. */
export function openingWait(label: string, step?: WorktreeStep): string {
  switch (step) {
    case "waiting_for_git":
      return "同じリポジトリで動いている git が終わるのを待っています…";
    case "worktree":
      return `${label} のワークツリーを作っています…`;
    case undefined:
      return `${label} を開いています…`;
  }
}

/** The same beside the name. */
export function openingNote(step?: WorktreeStep): string {
  switch (step) {
    case "waiting_for_git":
      return "別の git を待っています…";
    case "worktree":
      return "ワークツリーを作っています…";
    case undefined:
      return "開いています…";
  }
}

/** That it could not be opened, as a sentence; why is its state's detail. */
export function workspaceNotOpened(label: string): string {
  return `${label} を開けませんでした。`;
}

/** Why, of one that was still being opened when the last DevHub ended. */
export const OPENING_CUT_SHORT =
  "前回 DevHub を終了したとき、まだ開いている途中でした。";

/** That it could not be opened, beside the name. */
export const NOT_OPENED_NOTE = "開けませんでした";
