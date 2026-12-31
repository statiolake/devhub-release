/**
 * What git says of the buffer's lines (`CommandContext.gitLines`): the
 * stretches that differ from the file as git's index has it, which the
 * marks beside the lines draw, `]c` `[c` go to, and `do` and `:diffget` put
 * back (`motions/change.ts`, `actions/change.ts`).
 */

import { refused, type Result } from "../../model/result";
import { uncoded } from "../../model/vimErrors";
import { sharesLine, wholeLines, type LineSpan } from "./lineSpans";
import type { LineChange } from "../../model/lineDiff";
import type { CommandContext, ChangeContext, EditRef } from "./context";
import { insertLines, replaceLines } from "./targets";
import type { TextBuffer } from "./buffer";

/** In order; refused where there are none to know, as an error says it. */
export type GitLinesNow = Result<readonly LineChange[]>;

export interface GitLines {
  changes(): GitLinesNow;
}

export const noGitLines: GitLines = {
  changes: () => refused("Git が管理しているファイルではありません"),
};

/** The line the cursor stands on for `change`: its first, or the one lines were removed under. */
export function lineOf(change: LineChange): number {
  return Math.max(1, change.start);
}

export function spanOf(change: LineChange): LineSpan {
  const start = lineOf(change);
  return { start, end: Math.max(start, change.start + change.count - 1) };
}

export function changesOr(
  ctx: Pick<CommandContext, "gitLines" | "error">,
): readonly LineChange[] | undefined {
  const now = ctx.gitLines.changes();
  if (now.kind === "refused") {
    ctx.error(uncoded(`Git の変更はわかりません: ${now.refusal}`));
    return undefined;
  }
  if (now.value.length === 0) {
    ctx.error(uncoded("このファイルに Git の変更はありません"));
    return undefined;
  }
  return now.value;
}

export function changesIn(
  changes: readonly LineChange[],
  span: LineSpan,
): LineChange[] {
  return changes.filter((change) => sharesLine(spanOf(change), span));
}

/** Whether `text` has no line, as a file's has none: its buffer holds one empty line all the same. */
export const hasNoLine = (
  text: Pick<TextBuffer, "getLineCount" | "getLineContent">,
): boolean => text.getLineCount() === 1 && text.getLineContent(1) === "";

export function putBack(ctx: ChangeContext, change: LineChange): EditRef {
  const { start, count, was } = change;
  const { buffer } = ctx;
  const last = start + count - 1;
  // Lines changed, and the one line of an empty buffer, are written over.
  const over = count > 0 ? was.length > 0 : start === 0 && hasNoLine(buffer);
  if (!over)
    return count > 0
      ? replaceLines(ctx, { start, end: last }, was)
      : insertLines(ctx, start + 1, was);
  return ctx.edit(wholeLines(buffer, spanOf(change)), was.join("\n"));
}
