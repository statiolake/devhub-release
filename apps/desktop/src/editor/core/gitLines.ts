/**
 * What git says of the buffer's lines (`CommandContext.gitLines`): the
 * stretches that differ from the file as git's index has it, which the
 * marks beside the lines draw, `]c` `[c` go to, and `do` and `:diffget` put
 * back (`motions/change.ts`, `actions/change.ts`).
 */

import { wholeLines } from "./lineSpans";
import type { LineChange } from "../../model/lineDiff";
import type { ChangeContext, EditRef } from "./context";
import { editLines } from "./targets";

/** The current buffer's changes, in order; or why there are none to know, as an error says it. */
export type GitLinesNow = readonly LineChange[] | { readonly reason: string };

export interface GitLines {
  changes(): GitLinesNow;
}

/** What an engine has when it is given none. */
export const noGitLines: GitLines = {
  changes: () => ({ reason: "Git が管理しているファイルではありません" }),
};

/** The line the cursor stands on for `change`: its first, or the one lines were removed under. */
export function lineOf(change: LineChange): number {
  return Math.max(1, change.start);
}

/** The changes, when there are any; else it is said why not. */
export function changesOr(ctx: {
  readonly gitLines: GitLines;
  error(text: string): void;
}): readonly LineChange[] | undefined {
  const now = ctx.gitLines.changes();
  if ("reason" in now) {
    ctx.error(`E: Git の変更はわかりません: ${now.reason}`);
    return undefined;
  }
  if (now.length === 0) {
    ctx.error("E: このファイルに Git の変更はありません");
    return undefined;
  }
  return now;
}

/** The changes that touch the lines `from`..`to`: removed lines are where the line they were under is. */
export function changesIn(
  changes: readonly LineChange[],
  from: number,
  to: number,
): LineChange[] {
  return changes.filter(
    (change) =>
      lineOf(change) <= to &&
      Math.max(lineOf(change), change.start + change.count - 1) >= from,
  );
}

/** The lines of `change` as they were. */
export function putBack(ctx: ChangeContext, change: LineChange): EditRef {
  const { start, count, was } = change;
  const { buffer } = ctx;
  const last = start + count - 1;
  // Lines changed, and the one line of an empty buffer, are written over.
  const over =
    count > 0
      ? was.length > 0
      : start === 0 &&
        buffer.getLineCount() === 1 &&
        buffer.getLineContent(1) === "";
  if (!over)
    return count > 0
      ? editLines(ctx, start, last, was)
      : editLines(ctx, start + 1, start, was);
  return ctx.edit(
    wholeLines(buffer, Math.max(1, start), Math.max(1, last)),
    was.join("\n"),
  );
}
