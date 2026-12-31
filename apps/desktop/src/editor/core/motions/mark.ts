/** Jumping to a mark (`docs/editor.md` "Marks, jumps, macros"). */

import { vimError } from "../../../model/vimErrors";
import type { MotionContext, MotionResult } from "../context";
import { markAt, markName } from "../actions/marks";
import { clampPos } from "../cursors";
import { defineMotion } from "../registry";
import { firstNonBlankOf } from "../targets";
import { takesText } from "../types";

/** `buffer`: it is in that other one. */
function markPos(
  ctx: MotionContext,
): Pick<MotionResult, "pos" | "bufferId"> | undefined {
  const char = ctx.chars[0];
  const name = markName(char);
  if (name === undefined) {
    ctx.error(vimError.notAMark);
    return undefined;
  }
  const mark = markAt(ctx, name);
  const elsewhere = mark !== undefined && mark.bufferId !== ctx.buffer.id;
  if (
    mark === undefined ||
    // Vim's getmark(changefile): only a plain jump changes the buffer
    (elsewhere && takesText(ctx))
  ) {
    ctx.error(vimError.markNotSet);
    return undefined;
  }
  return elsewhere
    ? { pos: mark.pos, bufferId: mark.bufferId }
    : { pos: clampPos(ctx.buffer, mark.pos, "normal") };
}

export const markExact = defineMotion({
  id: "markExact",
  keys: ["`"],
  type: "exclusive",
  jump: true,
  absolute: true,
  numbered: true,
  chars: 1,
  run(ctx): MotionResult | undefined {
    return markPos(ctx);
  },
});

export const markLine = defineMotion({
  id: "markLine",
  keys: ["'"],
  type: "linewise",
  jump: true,
  absolute: true,
  chars: 1,
  run(ctx): MotionResult | undefined {
    const found = markPos(ctx);
    if (!found) return undefined;
    // In another buffer its text is not here: the mark's line, at column 1.
    if (found.bufferId !== undefined) {
      return {
        pos: { lineNumber: found.pos.lineNumber, column: 1 },
        bufferId: found.bufferId,
      };
    }
    return { pos: firstNonBlankOf(ctx.buffer, found.pos.lineNumber) };
  },
});
