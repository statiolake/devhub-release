/**
 * `CTRL-A` and `CTRL-X` (`:help CTRL-A`): add or subtract the count (1 by
 * default) to the number at or after each cursor, by `editor.number_formats` (decimal,
 * and `bin` `hex` `alpha` when set). The cursor ends on the number's last
 * character. A cursor with no number after it stays; the command fails
 * when there is none at any cursor. Cursors on one number change it once.
 */

import type { ChangeContext, EditRef } from "../context";
import { nrformats } from "../options/nrformats";
import { defineAction } from "../registry";
import { addToNumber } from "../text";

function add(ctx: ChangeContext, delta: number): void {
  const formats = ctx.option(nrformats).split(",");
  const done = new Map<string, EditRef>();
  let changed = false;
  ctx.cursors.cursors.forEach((cursor, index) => {
    const { lineNumber, column } = cursor.head;
    const edit = addToNumber(
      ctx.buffer.getLineContent(lineNumber),
      column - 1,
      delta,
      formats,
    );
    if (!edit) return;
    changed = true;
    const id = `${lineNumber}:${edit.start}`;
    let ref = done.get(id);
    if (!ref) {
      ref = ctx.edit(
        {
          startLineNumber: lineNumber,
          startColumn: edit.start + 1,
          endLineNumber: lineNumber,
          endColumn: edit.end + 1,
        },
        edit.text,
      );
      done.set(id, ref);
    }
    const placed = ref;
    ctx.placeCursor(index, (after) => {
      const range = after.rangeOf(placed);
      return { lineNumber: range.endLineNumber, column: range.endColumn - 1 };
    });
  });
  if (!changed) ctx.fail();
}

export const increment = defineAction({
  id: "increment",
  title: "カーソル位置の数値を増やす",
  english: "Increment Number",
  keys: ["<C-a>"],
  repeatable: true,
  run(ctx, count) {
    add(ctx, count);
  },
});

export const decrement = defineAction({
  id: "decrement",
  title: "カーソル位置の数値を減らす",
  english: "Decrement Number",
  keys: ["<C-x>"],
  repeatable: true,
  run(ctx, count) {
    add(ctx, -count);
  },
});
