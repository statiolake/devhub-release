/**
 * `>` `<` (`:help >`, `:help <`) and `=` (`:help =`). Shifting moves the
 * indent of every line of the targets by 'shiftwidth' (times the count in
 * visual mode, `3>`); a visual block shifts the text right of its left edge
 * instead. The cursor keeps its screen column ('nostartofline'), the text
 * moves under it. `=` is a language server's range formatting when one
 * provides it (`formatting.ts`, LS9); without one each line takes the indent
 * of the line before it (a blank line is emptied).
 */

import type { ChangeContext, OperatorTarget } from "../context";
import { expandtab, shiftwidth, tabstop } from "../options/indent";
import { formatSpans, spansOfLines } from "../formatting";
import { defineOperator } from "../registry";
import { vcolOf } from "../text";

const indentOf = (line: string) => /^[ \t]*/u.exec(line)?.[0] ?? "";

/** The whitespace that reaches screen column `from + width`, from `from`. */
function whitespace(ctx: ChangeContext, from: number, width: number): string {
  if (width <= 0) return "";
  if (ctx.option(expandtab)) return " ".repeat(width);
  const size = ctx.option(tabstop);
  const end = from + width;
  let out = "";
  let at = from;
  while (Math.floor(at / size) * size + size <= end) {
    out += "\t";
    at = Math.floor(at / size) * size + size;
  }
  return out + " ".repeat(end - at);
}

/** The distinct lines of the targets, in order. */
function linesOf(targets: readonly OperatorTarget[]): number[] {
  const lines = new Set<number>();
  for (const t of targets) {
    const [first, last] =
      t.type === "char"
        ? [t.range.startLineNumber, t.range.endLineNumber]
        : [t.startLine, t.endLine];
    for (let l = first; l <= last; l++) lines.add(l);
  }
  return [...lines].sort((a, b) => a - b);
}

/** How many times a visual `{count}>` shifts; a count in normal mode went to the target. */
function amountOf(ctx: ChangeContext): number {
  return ctx.mode.startsWith("visual") ? (ctx.count ?? 1) : 1;
}

function shiftLines(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  sign: 1 | -1,
): void {
  const amount = amountOf(ctx);
  const delta = sign * ctx.option(shiftwidth) * amount;
  const size = ctx.option(tabstop);
  const lines = linesOf(targets);
  for (const lineNumber of lines) {
    const text = ctx.buffer.getLineContent(lineNumber);
    // An empty line stays empty (a blank one is shifted).
    if (text === "") continue;
    const indent = indentOf(text);
    const width = Math.max(0, vcolOf(indent, indent.length, size) + delta);
    const next = whitespace(ctx, 0, width);
    if (next === indent) continue;
    ctx.edit(
      {
        startLineNumber: lineNumber,
        startColumn: 1,
        endLineNumber: lineNumber,
        endColumn: indent.length + 1,
      },
      next,
    );
  }
  if (lines.length > 2) {
    ctx.message(
      `${lines.length} lines ${sign > 0 ? ">" : "<"}ed ${amount} time${amount === 1 ? "" : "s"}`,
    );
  }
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
    const lineNumber = target.startLine + i;
    const text = ctx.buffer.getLineContent(lineNumber);
    const start = range.startColumn - 1;
    // A line that ends before the block starts is left alone.
    if (start >= text.length) return;
    const run = /^[ \t]*/u.exec(text.slice(start))?.[0] ?? "";
    const from = vcolOf(text, start, size);
    const oldWidth = vcolOf(text, start + run.length, size) - from;
    const next = whitespace(ctx, from, Math.max(0, oldWidth + delta));
    if (next === run) return;
    ctx.edit(
      {
        startLineNumber: lineNumber,
        startColumn: start + 1,
        endLineNumber: lineNumber,
        endColumn: start + run.length + 1,
      },
      next,
    );
  });
  const first = target.ranges[0];
  // The block's left edge stays where it was, the whitespace after it changes.
  ctx.placeCursor(target.cursor, () => ({
    lineNumber: first.startLineNumber,
    column: first.startColumn,
  }));
}

function shift(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  sign: 1 | -1,
): void {
  const blocks = targets.filter((t) => t.type === "block");
  if (blocks.length > 0) {
    for (const t of blocks) shiftBlock(ctx, t, sign);
    return;
  }
  shiftLines(ctx, targets, sign);
  for (const target of targets) {
    const first =
      target.type === "char" ? target.range.startLineNumber : target.startLine;
    // 'nostartofline': the text moves under the cursor's screen column.
    const cursor = ctx.cursors.cursors[target.cursor];
    ctx.placeCursor(target.cursor, { lineNumber: first, x: cursor.wantX });
  }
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
    const lines = linesOf(targets);
    // A language server's range formatter indents when there is one.
    if (ctx.features.provides("rangeFormatting")) {
      formatSpans(ctx, spansOfLines(lines), (after) => {
        for (const target of targets) {
          const first =
            target.type === "char"
              ? target.range.startLineNumber
              : target.startLine;
          after.placeCursor(target.cursor, (placed) => {
            const line = placed.map({
              lineNumber: first,
              column: 1,
            }).lineNumber;
            return {
              lineNumber: line,
              column: Math.min(
                indentOf(placed.buffer.getLineContent(line)).length + 1,
                Math.max(1, placed.buffer.getLineMaxColumn(line) - 1),
              ),
            };
          });
        }
      });
      return;
    }
    // Every line of a run takes the indent before the run's first line;
    // a line that is blank is emptied and does not set it.
    let current = "";
    let previous = 0;
    for (const lineNumber of lines) {
      if (lineNumber - 1 !== previous) {
        current =
          lineNumber > 1
            ? indentOf(ctx.buffer.getLineContent(lineNumber - 1))
            : "";
      }
      previous = lineNumber;
      const text = ctx.buffer.getLineContent(lineNumber);
      const indent = indentOf(text);
      const blank = indent.length === text.length;
      const next = blank ? "" : current;
      if (!blank) current = next;
      if (next === indent) continue;
      ctx.edit(
        {
          startLineNumber: lineNumber,
          startColumn: 1,
          endLineNumber: lineNumber,
          endColumn: indent.length + 1,
        },
        next,
      );
    }
    for (const target of targets) {
      const first =
        target.type === "char"
          ? target.range.startLineNumber
          : target.startLine;
      ctx.placeCursor(target.cursor, (after) => {
        const text = after.buffer.getLineContent(first);
        return {
          lineNumber: first,
          column: Math.min(indentOf(text).length + 1, Math.max(1, text.length)),
        };
      });
    }
  },
});
