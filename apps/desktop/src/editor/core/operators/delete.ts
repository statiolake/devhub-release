/**
 * `d` (`:help d`): it deletes its targets into the register (one value per
 * target) and places each cursor, with `"1`'s motion rule and `dd`'s special
 * cases.
 */

import type { ChangeContext, OperatorTarget } from "../context";
import { defineOperator } from "../registry";
import { startOfLine } from "../options/startofline";
import { editLines, targetText } from "../targets";
import { indentOf } from "../text";
import { isEmptyRange } from "../types";

/**
 * `:help d`: a characterwise delete over more than one line that starts at or
 * before the first non-blank and ends at the end of a line is linewise: a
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
    range.startColumn <= indentOf(start).length + 1 &&
    range.endColumn > end.length
  ) {
    return {
      type: "line",
      startLine: range.startLineNumber,
      endLine: range.endLineNumber,
      cursor: target.cursor,
      start: target.start,
      motion: target.motion,
      numbered: target.numbered,
    };
  }
  return target;
}

/**
 * Store what a delete or change removes, one value per target, in the
 * register `"1` / `"-` rule (a `numbered` motion's always in `"1`). Nothing
 * deleted (`cl` on an empty line) leaves the registers as they are.
 */
export function storeDeleted(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
): void {
  if (targets.every((t) => t.type === "char" && isEmptyRange(t.range))) return;
  ctx.registers.delete(
    ctx.register,
    {
      type: targets[0].type,
      values: targets.map((t) => targetText(ctx.buffer, t)),
    },
    { numbered: targets.some((t) => t.numbered === true) },
  );
}

/**
 * Where a line target's delete reaches when it is one of a run of adjacent
 * line targets down to the last line (`dd` at N cursors on the last N
 * lines): the run's first takes the line break before the run, its last
 * stops at the buffer's end, so the edits touch and never overlap.
 */
type RunPart = { readonly first: boolean } | undefined;

/** For each target (sorted, merged), its part in a run of line targets down to the last line. */
function runsToEnd(
  targets: readonly OperatorTarget[],
  lines: number,
): RunPart[] {
  const parts: RunPart[] = targets.map(() => undefined);
  let next = lines + 1;
  for (let i = targets.length - 1; i >= 0; i--) {
    const t = targets[i];
    if (t.type !== "line" || t.endLine !== next - 1) break;
    parts[i] = { first: true };
    if (i + 1 < targets.length && parts[i + 1]) parts[i + 1] = { first: false };
    next = t.startLine;
  }
  return parts;
}

/** Delete one target; where its cursor goes. */
export function deleteTarget(
  ctx: ChangeContext,
  target: OperatorTarget,
  run?: RunPart,
): void {
  const lines = ctx.buffer.getLineCount();
  if (target.type === "char") {
    ctx.edit(target.range, "");
    ctx.placeCursor(target.cursor, target.start);
    return;
  }
  if (target.type === "block") {
    for (const range of target.ranges) ctx.edit(range, "");
    ctx.placeCursor(target.cursor, target.start);
    return;
  }
  const { startLine, endLine } = target;
  if (run) {
    const before = run.first && startLine > 1;
    ctx.edit(
      {
        startLineNumber: before ? startLine - 1 : startLine,
        startColumn: before ? ctx.buffer.getLineMaxColumn(startLine - 1) : 1,
        endLineNumber: endLine === lines ? endLine : endLine + 1,
        endColumn: endLine === lines ? ctx.buffer.getLineMaxColumn(endLine) : 1,
      },
      "",
    );
  } else editLines(ctx, startLine, endLine, []);
  // On the line that is now there.
  const cursor = ctx.cursors.cursors[target.cursor];
  ctx.placeCursor(target.cursor, {
    lineNumber: startLine,
    x: startOfLine(ctx, cursor),
  });
}

export const deleteOperator = defineOperator({
  id: "delete",
  keys: ["d"],
  run(ctx, raw) {
    const targets = raw.map((t) => asDeleted(ctx, t));
    storeDeleted(ctx, targets);
    const runs = runsToEnd(targets, ctx.buffer.getLineCount());
    targets.forEach((target, i) => deleteTarget(ctx, target, runs[i]));
  },
});
