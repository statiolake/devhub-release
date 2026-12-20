/**
 * Visual-block mode (`:help blockwise-visual`, `docs/editor.md` "Multiple
 * cursors"): `<C-v>`, `O`, block `I A` and `r`. `$` is the motion's (it
 * leaves `wantX` at `"eol"`, and the block then goes to every line's end);
 * `d y c` and the block registers are the operators', put is `put.ts`'s.
 *
 * - `<C-v>` starts blockwise visual mode in normal mode (every cursor starts
 *   a rectangle, so N cursors are N rectangles); in another visual mode it
 *   switches to this one, and in this one it leaves. A count is not used.
 * - `O` moves to the other corner of the same line, sideways; in the other
 *   visual modes it is `o`.
 * - `I` `A` start insert mode with **one cursor per line of the block**: at
 *   its left edge, or after its right edge (`$A`: at every line end). `I`
 *   leaves out a line too short to reach the block, `A` pads it with spaces
 *   first (except after `$`). Typing is multi-cursor typing, and `<Esc>`
 *   keeps the cursors, a second `<Esc>` collapses them. In
 *   characterwise visual mode they are linewise: at the start of the first
 *   line, at the end of the last. They are operators bound in visual mode
 *   (Vim's OP_INSERT, OP_APPEND), so `.` repeats them, with what was typed,
 *   on a block of the same size at each cursor.
 * - `r{char}` replaces every character of the selection (all three visual
 *   modes; a block leaves a short line's missing cells alone) and leaves
 *   visual mode, the cursor at the top left. An operator too: `.` repeats it
 *   on the same amount of text.
 */

import type { ChangeContext, OperatorTarget, Placement, Pos } from "../context";
import { tabstop } from "../options/indent";
import { defineAction, defineOperator } from "../registry";
import { colOfVcol, graphemes, vcolOf } from "../text";

const cells = (text: string, size: number) => vcolOf(text, text.length, size);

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
          : { head: c.anchor, anchor: c.head },
      ),
      ctx.cursors.primary,
    );
  },
});

// ---- I A -------------------------------------------------------------------------

/*
 * Block `I` `A` and visual `r` are operators bound in visual mode only (as
 * Vim's OP_INSERT, OP_APPEND, OP_REPLACE): the engine gives them the
 * selections as targets, and `.` gives them the same amount of text from
 * each cursor.
 */

/** Insert mode at `places` (by the target's cursor), the cursors of one block's lines among them. */
function startAt(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  placesOf: (target: OperatorTarget) => Placement[],
): void {
  const all: Placement[] = [];
  let primary = 0;
  for (const target of targets) {
    if (target.cursor === ctx.cursors.primary) primary = all.length;
    all.push(...placesOf(target));
  }
  if (all.length === 0) {
    ctx.fail();
    return;
  }
  ctx.placeCursors(all, Math.min(primary, all.length - 1));
  ctx.startInsert();
}

/** The last line a charwise or linewise target covers (one ending at a line start stops above it). */
function lastLine(target: OperatorTarget): number {
  if (target.type !== "char") return target.endLine;
  const { range } = target;
  return range.endLineNumber > range.startLineNumber && range.endColumn === 1
    ? range.endLineNumber - 1
    : range.endLineNumber;
}

function blockInsert(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  append: boolean,
): void {
  const size = ctx.option(tabstop);
  startAt(ctx, targets, (target): Placement[] => {
    if (target.type !== "block") {
      // as Vim: the other visual modes are linewise here
      if (append) {
        const line = lastLine(target);
        return [
          { lineNumber: line, column: ctx.buffer.getLineMaxColumn(line) },
        ];
      }
      const first =
        target.type === "char"
          ? target.range.startLineNumber
          : target.startLine;
      return [{ lineNumber: first, column: 1 }];
    }
    const places: Placement[] = [];
    if (!append) {
      target.ranges.forEach((range, i) => {
        const empty = range.startColumn === range.endColumn;
        // a line too short to reach the block is left out, the first one apart
        if (empty && i > 0) return;
        places.push({
          lineNumber: range.startLineNumber,
          column: range.startColumn,
        });
      });
      return places;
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
      const total = cells(text, size);
      if (toEol || total >= right) {
        places.push({
          lineNumber,
          column: toEol ? text.length + 1 : range.endColumn,
        });
        continue;
      }
      const end = text.length + 1;
      const edit = ctx.edit(
        {
          startLineNumber: lineNumber,
          startColumn: end,
          endLineNumber: lineNumber,
          endColumn: end,
        },
        " ".repeat(right - total),
      );
      places.push((after) => {
        const at = after.rangeOf(edit);
        return { lineNumber: at.endLineNumber, column: at.endColumn };
      });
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
    const same = (text: string) =>
      text
        .split(/(\r\n|\n)/u)
        .map((part) =>
          part === "\n" || part === "\r\n"
            ? part
            : graphemes(part)
                .map(() => typed)
                .join(""),
        )
        .join("");
    for (const target of targets) {
      const index = target.cursor;
      if (target.type === "char") {
        ctx.edit(target.range, same(ctx.buffer.getValueInRange(target.range)));
        ctx.placeCursor(index, {
          lineNumber: target.range.startLineNumber,
          column: target.range.startColumn,
        });
      } else if (target.type === "line") {
        for (let line = target.startLine; line <= target.endLine; line++) {
          ctx.edit(
            {
              startLineNumber: line,
              startColumn: 1,
              endLineNumber: line,
              endColumn: ctx.buffer.getLineMaxColumn(line),
            },
            same(ctx.buffer.getLineContent(line)),
          );
        }
        ctx.placeCursor(index, { lineNumber: target.startLine, column: 1 });
      } else {
        for (const range of target.ranges)
          ctx.edit(range, same(ctx.buffer.getValueInRange(range)));
        const first = target.ranges[0];
        ctx.placeCursor(index, {
          lineNumber: first.startLineNumber,
          column: first.startColumn,
        });
      }
    }
  },
});
