/**
 * `>` `<` (`:help >`) and `=` (`:help =`). Without a language server's range
 * formatting `=` gives each line the indent of the line with text before it (a
 * blank line is emptied).
 */

import { rangeInLine } from "../../../model/rangeInLine";
import { isVisual } from "../types";
import { linesIn, spansOfLines } from "../lineSpans";
import type { ChangeContext, OperatorTarget } from "../context";
import { newLineIndent, shiftLines, writeIndent } from "../indents";
import { expandtab, shiftwidth, tabstop } from "../options/indent";
import { onLine } from "../options/startofline";
import { formatSpans } from "../formatting";
import { defineOperator } from "../registry";
import { vcolOf, indentOf, isBlankLine } from "../text";
import { indentOfCells } from "../textFormat";
import { linesOf, startOf, targetSpans } from "../targets";

/** Each once, in order. */
function allLines(targets: readonly OperatorTarget[]): number[] {
  const lines = new Set(linesIn(targets.map(linesOf)));
  return [...lines].sort((a, b) => a - b);
}

/** How many times a visual `{count}>` shifts; a count in normal mode went to the target. */
function amountOf(ctx: ChangeContext): number {
  return isVisual(ctx.mode) ? (ctx.count ?? 1) : 1;
}

/**
 * The whitespace at their left edges grows or shrinks. What reaches the next
 * block on the line is that one's.
 */
function shiftBlocks(
  ctx: ChangeContext,
  blocks: readonly OperatorTarget[],
  sign: 1 | -1,
): void {
  const delta = sign * ctx.option(shiftwidth) * amountOf(ctx);
  const size = ctx.option(tabstop);
  targetSpans(ctx, blocks).forEach((range, i, all) => {
    const lineNumber = range.startLineNumber;
    const next = all.at(i + 1);
    const room =
      next?.startLineNumber === lineNumber ? next.startColumn - 1 : undefined;
    const text = ctx.buffer.getLineContent(lineNumber);
    const start = range.startColumn - 1;
    if (start >= text.length) return;
    const run = indentOf(text.slice(start, room));
    const from = vcolOf(text, start, size);
    const oldWidth = vcolOf(text, start + run.length, size) - from;
    const blanks = indentOfCells(
      Math.max(0, oldWidth + delta),
      size,
      ctx.option(expandtab),
      from,
    );
    if (blanks === run) return;
    ctx.edit(
      rangeInLine(lineNumber, start + 1, start + run.length + 1),
      blanks,
    );
  });
  for (const target of blocks) {
    const first = startOf(target);
    ctx.placeCursor(target.cursor, () => first);
  }
}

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
    shiftBlocks(ctx, blocks, sign);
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
      const blank = isBlankLine(ctx.buffer.getLineContent(lineNumber));
      writeIndent(ctx, lineNumber, blank ? "" : current);
    }
    toFirstLines(ctx, targets);
  },
});
