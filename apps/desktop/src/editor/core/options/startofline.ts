/**
 * `editor.start_of_line` (`:help 'startofline'`): where a command that goes
 * to a line leaves the cursor there. On: the line's first non-blank. Off
 * (the default): the column kept (curswant). Asked, here alone, by every
 * command Neovim asks it for: `G` `gg` `{N}%` `H` `M` `L`, `CTRL-D` and the
 * other scrolls, the linewise `d` `>` `<` `=` (and `gc`, which leaves the
 * cursor as `>` does), `:{n}`, `:m` and `:t`.
 */

import { positionAtWantX } from "../change";
import type { LineX, MotionContext, MotionResult } from "../context";
import { defineOption } from "../registry";
import { firstNonBlankOf } from "../targets";
import type { Cursor } from "../types";

export const startofline = defineOption<boolean>({
  setting: "editor.start_of_line",
});

/** Where on the line it goes to a command leaves `cursor`. */
export function startOfLine(
  ctx: Pick<MotionContext, "option">,
  cursor: Cursor,
): LineX {
  return ctx.option(startofline) ? "nonBlank" : cursor.wantX;
}

/** A motion to line `lineNumber`. */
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
