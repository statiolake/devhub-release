/** `CTRL-A` and `CTRL-X` (`:help CTRL-A`). */

import { rangeInLine } from "../../../model/rangeInLine";
import type { ChangeContext, EditRef } from "../context";
import { nrformats } from "../options/nrformats";
import { defineAction } from "../registry";
import { addToNumber } from "../text";

export const numberFormats = (ctx: ChangeContext): readonly string[] =>
  ctx.option(nrformats).split(",");

function add(ctx: ChangeContext, delta: number): void {
  const formats = numberFormats(ctx);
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
        rangeInLine(lineNumber, edit.start + 1, edit.end + 1),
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
