import type { InsertContext } from "./context";
import { toEndOf } from "./change";
import { valueText } from "./registers";
import { range, type RegisterValue } from "./types";

/** Puts `textOf(i)` at each cursor, the cursor after it; an empty one leaves its cursor. */
export function putAtCursors(
  ctx: InsertContext,
  textOf: (index: number) => string,
): void {
  ctx.cursors.cursors.forEach((cursor, index) => {
    const text = textOf(index);
    if (text === "") return;
    const edit = ctx.edit(range(cursor.head, cursor.head), text);
    ctx.placeCursor(index, toEndOf(edit));
  });
}

/** What each cursor gets of a register's `value`, spread over them as a put spreads it. */
export function eachText(
  ctx: InsertContext,
  value: RegisterValue,
): (index: number) => string {
  const each = ctx.registers.forPut(value, ctx.cursors.cursors.length);
  return (index) => valueText(each[index]);
}
