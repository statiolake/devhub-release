/**
 * Entering insert mode (`:help inserting`): `i a I A gI o O`. A count types
 * the insert that many times (`3ix<Esc>`), in one undo step. `gi` starts at
 * the `'^` mark, where insert mode last stopped.
 */

import type { ChangeContext } from "../context";
import { defineAction } from "../registry";
import { clampPos } from "../cursors";
import { marks } from "./marks";
import { isBlank, nextGrapheme } from "../text";

/** Put every cursor at the column `columnOf` gives for its line. */
function placeAtColumn(
  ctx: ChangeContext,
  columnOf: (text: string) => number,
): void {
  ctx.cursors.cursors.forEach((cursor, index) => {
    const { lineNumber } = cursor.head;
    ctx.placeCursor(index, {
      lineNumber,
      column: columnOf(ctx.buffer.getLineContent(lineNumber)),
    });
  });
}

function indentLength(text: string): number {
  let n = 0;
  while (n < text.length && isBlank(text[n])) n++;
  return n;
}

export const insertBefore = defineAction({
  id: "insertBefore",
  keys: ["i"],
  repeatable: true,
  run(ctx, count) {
    ctx.startInsert({ count });
  },
});

export const appendAfter = defineAction({
  id: "appendAfter",
  keys: ["a"],
  repeatable: true,
  run(ctx, count) {
    ctx.cursors.cursors.forEach((cursor, index) => {
      const { lineNumber, column } = cursor.head;
      const text = ctx.buffer.getLineContent(lineNumber);
      ctx.placeCursor(index, {
        lineNumber,
        column: nextGrapheme(text, column - 1) + 1,
      });
    });
    ctx.startInsert({ count });
  },
});

export const insertFirstNonBlank = defineAction({
  id: "insertFirstNonBlank",
  keys: ["I"],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, (text) => indentLength(text) + 1);
    ctx.startInsert({ count });
  },
});

export const insertColumnOne = defineAction({
  id: "insertColumnOne",
  keys: ["gI"],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, () => 1);
    ctx.startInsert({ count });
  },
});

/** `gi`: insert where insert mode stopped last (`'^`), as `i` where there is none. */
export const insertAtLastStop = defineAction({
  id: "insertAtLastStop",
  keys: ["gi"],
  repeatable: true,
  run(ctx, count) {
    const stop = ctx.get(marks).get("^");
    if (stop) {
      ctx.placeCursors([clampPos(ctx.buffer, stop, "insert")], 0);
    }
    ctx.startInsert({ count });
  },
});

export const appendAtEnd = defineAction({
  id: "appendAtEnd",
  keys: ["A"],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, (text) => text.length + 1);
    ctx.startInsert({ count });
  },
});

/** `o`: from the line end, the host's newline opens the line (indent included). */
export const openBelow = defineAction({
  id: "openBelow",
  keys: ["o"],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, (text) => text.length + 1);
    ctx.startInsert({
      count,
      beforeEach: (insert) => insert.insert.newline(),
    });
  },
});

/**
 * `O`: the host's newline can only open a line below, so the line above is
 * opened by an edit at the line start carrying the line's own indent (Vim's
 * 'autoindent'). A count's repetitions are a newline after the text typed,
 * as Vim's (`3Ox` makes three lines, the cursor on the last).
 */
export const openAbove = defineAction({
  id: "openAbove",
  keys: ["O"],
  repeatable: true,
  run(ctx, count) {
    ctx.startInsert({
      count,
      beforeEach: (insert, repetition) => {
        if (repetition > 0) {
          insert.insert.newline();
          return;
        }
        insert.cursors.cursors.forEach((cursor, index) => {
          const { lineNumber } = cursor.head;
          const text = insert.buffer.getLineContent(lineNumber);
          const indent = text.slice(0, indentLength(text));
          const ref = insert.edit(
            {
              startLineNumber: lineNumber,
              startColumn: 1,
              endLineNumber: lineNumber,
              endColumn: 1,
            },
            indent + "\n",
          );
          insert.placeCursor(index, (after) => ({
            lineNumber: after.rangeOf(ref).startLineNumber,
            column: indent.length + 1,
          }));
        });
      },
    });
  },
});
