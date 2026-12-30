/** `d` (`:help d`). */

import type { ChangeContext, OperatorTarget } from "../context";
import { defineOperator } from "../registry";
import type { LineSpan } from "../lineSpans";
import { onLine } from "../options/startofline";
import { targetsValue, deleteLines, rangesOf } from "../targets";
import { isInIndent, isBlankLine } from "../text";
import { isEmptyRange } from "../types";

/**
 * `:help d`: a characterwise delete over more than one line that starts at or
 * before the first non-blank and has only blanks after it on its last line is linewise: a
 * motion's or a text object's, never a visual selection's or its `.` repeat's
 * (both `visual`) or a forced one's (`dvj`), as Vim's `op_delete`
 * (`!oap->is_VIsual && oap->motion_force == NUL`).
 */
export function asDeleted(
  ctx: ChangeContext,
  target: OperatorTarget,
): OperatorTarget {
  if (target.type !== "char" || target.visual || target.forced) return target;
  const { range } = target;
  if (range.endLineNumber === range.startLineNumber) return target;
  const start = ctx.buffer.getLineContent(range.startLineNumber);
  const end = ctx.buffer.getLineContent(range.endLineNumber);
  if (
    isInIndent(start, range.startColumn) &&
    isBlankLine(end.slice(range.endColumn - 1))
  ) {
    return {
      type: "line",
      lines: { start: range.startLineNumber, end: range.endLineNumber },
      cursor: target.cursor,
      start: target.start,
      motion: target.motion,
      numbered: target.numbered,
    };
  }
  return target;
}

/**
 * One value per target; a `numbered` motion's always goes in `"1`. Nothing
 * deleted (`cl` on an empty line) leaves the registers as they are.
 */
export function storeDeleted(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
): void {
  if (targets.every((t) => t.type === "char" && isEmptyRange(t.range))) return;
  ctx.registers.delete(ctx.register, targetsValue(ctx.buffer, targets), {
    numbered: targets.some((t) => t.numbered === true),
  });
}

export const deleteOperator = defineOperator({
  id: "delete",
  keys: ["d"],
  stores: true,
  run(ctx, raw) {
    const targets = raw.map((t) => asDeleted(ctx, t));
    storeDeleted(ctx, targets);
    const lines: LineSpan[] = [];
    for (const target of targets) {
      if (target.type === "line") {
        lines.push(target.lines);
        // On the line that is then there.
        ctx.placeCursor(
          target.cursor,
          onLine(ctx, target.cursor, target.lines.start),
        );
        continue;
      }
      for (const range of rangesOf(target)) ctx.edit(range, "");
      ctx.placeCursor(target.cursor, target.start);
    }
    deleteLines(ctx, lines);
  },
});
