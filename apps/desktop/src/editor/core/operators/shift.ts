/**
 * `>` `<` (`:help >`, `:help <`) and `=` (`:help =`). Shifting moves the
 * indent of every line of the targets by `editor.indent_width` (times the count in
 * visual mode, `3>`); a visual block shifts the text right of its left edge
 * instead. The cursor goes to the first line (`startOfLine`: the text moves
 * under its screen column, by default). `=` is a language server's range formatting when one
 * provides it (`formatting.ts`); without one each line takes the indent
 * of the line with text before it (a blank line is emptied).
 */

import { rangeInLine } from "../../../model/rangeInLine";
import { isVisual, rangeStart } from "../types";
import { linesIn, spansOfLines } from "../lineSpans";
import type { ChangeContext, OperatorTarget } from "../context";
import { newLineIndent, shiftLines } from "../indents";
import { expandtab, shiftwidth, tabstop } from "../options/indent";
import { onLine } from "../options/startofline";
import { formatSpans } from "../formatting";
import { defineOperator } from "../registry";
import { vcolOf, indentOf, isBlankLine } from "../text";
import { indentOfCells } from "../textFormat";
import { linesOf } from "../targets";

/** The distinct lines of the targets, in order. */
function allLines(targets: readonly OperatorTarget[]): number[] {
  const lines = new Set(linesIn(targets.map(linesOf)));
  return [...lines].sort((a, b) => a - b);
}

/** How many times a visual `{count}>` shifts; a count in normal mode went to the target. */
function amountOf(ctx: ChangeContext): number {
  return isVisual(ctx.mode) ? (ctx.count ?? 1) : 1;
}

/** A visual block: the whitespace at its left edge grows or shrinks. */
function shiftBlock(
  ctx: ChangeContext,
  target: OperatorTarget & { type: "block" },
  sign: 1 | -1,
): void {
  const delta = sign * ctx.option(shiftwidth) * amountOf(ctx);
  const size = ctx.option(tabstop);
  target.ranges.forEach((range, i) => {
    const lineNumber = target.lines.start + i;
    const text = ctx.buffer.getLineContent(lineNumber);
    const start = range.startColumn - 1;
    // A line that ends before the block starts is left alone.
    if (start >= text.length) return;
    const run = indentOf(text.slice(start));
    const from = vcolOf(text, start, size);
    const oldWidth = vcolOf(text, start + run.length, size) - from;
    const next = indentOfCells(
      Math.max(0, oldWidth + delta),
      size,
      ctx.option(expandtab),
      from,
    );
    if (next === run) return;
    ctx.edit(rangeInLine(lineNumber, start + 1, start + run.length + 1), next);
  });
  const first = target.ranges[0];
  // The block's left edge stays where it was, the whitespace after it changes.
  ctx.placeCursor(target.cursor, () => rangeStart(first));
}

/** Each target's cursor to its first line. */
function toFirstLines(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
): void {
  for (const target of targets)
    ctx.placeCursor(
      target.cursor,
      onLine(ctx, target.cursor, linesOf(target).start),
    );
}

function shift(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  sign: 1 | -1,
): void {
  const blocks = targets.filter((t) => t.type === "block");
  if (blocks.length > 0) {
    ctx.markChanged(targets);
    for (const t of blocks) shiftBlock(ctx, t, sign);
    return;
  }
  const delta = sign * ctx.option(shiftwidth) * amountOf(ctx);
  shiftLines(ctx, allLines(targets), delta);
  toFirstLines(ctx, targets);
}

export const shiftRightOperator = defineOperator({
  id: "shiftRight",
  keys: [">"],
  run(ctx, targets) {
    shift(ctx, targets, 1);
  },
});

export const shiftLeftOperator = defineOperator({
  id: "shiftLeft",
  keys: ["<lt>"],
  run(ctx, targets) {
    shift(ctx, targets, -1);
  },
});

export const reindentOperator = defineOperator({
  id: "reindent",
  keys: ["="],
  run(ctx, targets) {
    const lines = allLines(targets);
    // A language server's range formatter indents when there is one.
    if (ctx.features.provides("rangeFormatting")) {
      formatSpans(ctx, spansOfLines(lines), (after) => {
        for (const target of targets) {
          const { lineNumber, x } = onLine(
            ctx,
            target.cursor,
            linesOf(target).start,
          );
          after.placeCursor(target.cursor, (placed) => ({
            lineNumber: placed.map({ lineNumber, column: 1 }).lineNumber,
            x,
          }));
        }
      });
      return;
    }
    ctx.markChanged(targets);
    // Every line of a run takes the indent of the nearest line with text
    // before the run; a line that is blank is emptied and does not set it.
    let current = "";
    let previous = 0;
    for (const lineNumber of lines) {
      if (lineNumber - 1 !== previous) {
        let above = lineNumber - 1;
        while (above > 0 && isBlankLine(ctx.buffer.getLineContent(above)))
          above--;
        current =
          above > 0 ? newLineIndent(ctx, ctx.buffer.getLineContent(above)) : "";
      }
      previous = lineNumber;
      const text = ctx.buffer.getLineContent(lineNumber);
      const indent = indentOf(text);
      const blank = isBlankLine(text);
      const next = blank ? "" : current;
      if (!blank) current = next;
      if (next === indent) continue;
      ctx.edit(rangeInLine(lineNumber, 1, indent.length + 1), next);
    }
    toFirstLines(ctx, targets);
  },
});
