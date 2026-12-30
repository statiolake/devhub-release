/**
 * Visual-block mode (`:help blockwise-visual`, `docs/editor.md` "Multiple
 * cursors"): `<C-v>`, `O`, block `I A` and `r`. `$` is the motion's (it leaves
 * `wantX` at `"eol"`); `d y c` and the block registers are the operators', put
 * is `put.ts`'s.
 *
 * `I` `A` and `r` are operators bound in visual mode, so that `.` repeats them
 * (Vim's OP_INSERT, OP_APPEND, OP_REPLACE). Outside a block `I` is at the start
 * of the first line, `A` after the text selected.
 *
 * `r<CR>` fails: Vim puts the character CR in the text for each, which the
 * buffer here cannot hold (it is a line's end).
 */

import { graphemes } from "../../../model/graphemes";
import { rangeInLine } from "../../../model/rangeInLine";
import { toEndOf } from "../change";
import { insertAt } from "../operators/change";
import { rangeStart, turned } from "../types";
import type { ChangeContext, OperatorTarget, Placement, Pos } from "../context";
import { tabstop } from "../options/indent";
import { defineAction, defineOperator } from "../registry";
import { linesOf, reachedBy, startOf, targetSpans } from "../targets";
import { blanksTo, cellsOf, colOfVcol, vcolOf } from "../text";

// ---- <C-v> O -------------------------------------------------------------------

export const visualBlock = defineAction({
  id: "visualBlock",
  title: "矩形のビジュアルモード",
  english: "Visual Block Mode",
  keys: ["<C-v>"],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.enterMode(ctx.mode === "visualBlock" ? "normal" : "visualBlock");
  },
});

export const visualBlockOtherCorner = defineAction({
  id: "visualBlockOtherCorner",
  title: "矩形選択の同じ行のもう一方の角へ",
  english: "Go to Other Corner of Block",
  keys: ["O"],
  modes: ["visual"],
  run(ctx) {
    const size = ctx.option(tabstop);
    const sideways = (from: Pos, to: Pos): Pos => {
      const text = ctx.buffer.getLineContent(from.lineNumber);
      const found = colOfVcol(
        text,
        vcolOf(ctx.buffer.getLineContent(to.lineNumber), to.column - 1, size),
        size,
      );
      return { lineNumber: from.lineNumber, column: found.col + 1 };
    };
    ctx.placeCursors(
      ctx.cursors.cursors.map((c) =>
        ctx.mode === "visualBlock"
          ? {
              head: sideways(c.head, c.anchor),
              anchor: sideways(c.anchor, c.head),
            }
          : turned(c),
      ),
      ctx.cursors.primary,
    );
  },
});

// ---- I A -------------------------------------------------------------------------

function blockInsert(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  append: boolean,
): void {
  const size = ctx.option(tabstop);
  insertAt(ctx, targets, (target) => {
    if (target.type !== "block") {
      const { start, end } = linesOf(target);
      if (!append) return [{ lineNumber: start, column: 1 }];
      return [
        {
          lineNumber: end,
          column:
            target.type === "char" && end === target.range.endLineNumber
              ? target.range.endColumn
              : ctx.buffer.getLineMaxColumn(end),
        },
      ];
    }
    const places: Placement[] = [];
    if (!append) {
      return reachedBy(ctx.buffer, target, size).map(rangeStart);
    }
    const toEol = target.toEol;
    // The right edge: where the ranges end on the lines that reach it.
    const right = Math.max(
      ...target.ranges.map((r) =>
        vcolOf(
          ctx.buffer.getLineContent(r.startLineNumber),
          r.endColumn - 1,
          size,
        ),
      ),
    );
    for (const range of target.ranges) {
      const lineNumber = range.startLineNumber;
      const text = ctx.buffer.getLineContent(lineNumber);
      const total = cellsOf(text, size);
      if (toEol || total >= right) {
        places.push({
          lineNumber,
          column: toEol ? text.length + 1 : range.endColumn,
        });
        continue;
      }
      const end = text.length + 1;
      const edit = ctx.edit(
        rangeInLine(lineNumber, end, end),
        blanksTo(right, text, size),
      );
      places.push(toEndOf(edit));
    }
    return places;
  });
}

export const visualBlockInsert = defineOperator({
  id: "visualBlockInsert",
  keys: ["I"],
  modes: ["visual"],
  run: (ctx, targets) => blockInsert(ctx, targets, false),
});

export const visualBlockAppend = defineOperator({
  id: "visualBlockAppend",
  keys: ["A"],
  modes: ["visual"],
  run: (ctx, targets) => blockInsert(ctx, targets, true),
});

// ---- r -------------------------------------------------------------------------------

export const visualReplaceChar = defineOperator({
  id: "visualReplaceChar",
  keys: ["r"],
  modes: ["visual"],
  charsAfterTarget: 1,
  run(ctx, targets) {
    const typed = ctx.chars[0];
    if (typed === undefined || typed === "" || typed === "\r") {
      ctx.fail();
      return;
    }
    const same = (text: string) => typed.repeat(graphemes(text).length);
    ctx.markChanged(targets);
    for (const range of targetSpans(ctx, targets))
      ctx.edit(range, same(ctx.buffer.getValueInRange(range)));
    for (const target of targets)
      ctx.placeCursor(target.cursor, startOf(target));
  },
});
