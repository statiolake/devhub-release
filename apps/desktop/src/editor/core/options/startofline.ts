/**
 * `editor.start_of_line` (`:help 'startofline'`) is asked, here alone, by every
 * command Neovim asks it for: `G` `gg` `{N}%` `H` `M` `L`, `CTRL-D` and the
 * other scrolls, the linewise `d` `>` `<` `=` (and `gc`, which leaves the
 * cursor as `>` does), `:{n}`, `:m` and `:t`.
 */

import { positionAtWantX } from "../change";
import type {
  OnLine,
  ChangeContext,
  LineX,
  MotionContext,
  MotionResult,
} from "../context";
import { defineOption } from "../registry";
import { firstNonBlankOf } from "../targets";
import type { Cursor } from "../types";

export const startofline = defineOption({
  setting: "editor.start_of_line",
});

/** Where on the line it goes to a command leaves `cursor`. */
export function startOfLine(
  ctx: Pick<MotionContext, "option">,
  cursor: Cursor,
): LineX {
  return ctx.option(startofline) ? "nonBlank" : cursor.wantX;
}

export function onLine(
  ctx: Pick<ChangeContext, "option" | "cursors">,
  index: number,
  lineNumber: number,
): OnLine {
  return { lineNumber, x: startOfLine(ctx, ctx.cursors.cursors[index]) };
}

export function toLine(
  ctx: MotionContext,
  cursor: Cursor,
  lineNumber: number,
): MotionResult {
  const x = startOfLine(ctx, cursor);
  return x === "nonBlank"
    ? { pos: firstNonBlankOf(ctx.buffer, lineNumber) }
    : { pos: positionAtWantX(ctx.view, lineNumber, x), wantX: x };
}
