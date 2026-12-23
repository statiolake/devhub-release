/**
 * Jumping to a mark: `` `{mark} `` goes to its exact place (exclusive), `'{mark}` to the first
 * non-blank of its line (linewise). Both are jumps, and absolute: with N
 * cursors they collapse to one. A mark that is not set is E20, a char that is
 * no mark E78. A file mark (`` `A ``) in another buffer has the window show
 * that buffer, at the mark (`MotionResult.buffer`; `'A` at its line's
 * column 1, the text being elsewhere); after an operator or in visual mode
 * it is E20, as Vim's.
 */

import { vimError } from "../../../model/vimErrors";
import type { MotionContext, MotionResult } from "../context";
import { markAt, markName } from "../actions/marks";
import { clampPos } from "../cursors";
import { defineMotion } from "../registry";
import { isBlank } from "../text";
import { isVisual, type BufferId, type Pos } from "../types";

function markPos(
  ctx: MotionContext,
): Pos | { pos: Pos; buffer: BufferId } | undefined {
  const char = ctx.chars[0];
  const name = markName(char);
  if (name === undefined) {
    ctx.error(vimError.notAMark);
    return undefined;
  }
  const mark = markAt(ctx, name);
  const elsewhere = mark !== undefined && mark.buffer !== ctx.buffer.id;
  if (
    mark === undefined ||
    // Vim's getmark(changefile): only a plain jump changes the buffer
    (elsewhere && (ctx.operator !== undefined || isVisual(ctx.mode)))
  ) {
    ctx.error(vimError.markNotSet);
    return undefined;
  }
  return elsewhere ? mark : clampPos(ctx.buffer, mark.pos, "normal");
}

export const markExact = defineMotion({
  id: "markExact",
  keys: ["`"],
  type: "exclusive",
  jump: true,
  absolute: true,
  numbered: true,
  chars: 1,
  run(ctx): Pos | MotionResult | undefined {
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
    if ("buffer" in found) {
      return {
        pos: { lineNumber: found.pos.lineNumber, column: 1 },
        buffer: found.buffer,
      };
    }
    const pos = found;
    const text = ctx.buffer.getLineContent(pos.lineNumber);
    let n = 0;
    while (n < text.length && isBlank(text[n])) n++;
    return {
      pos: clampPos(
        ctx.buffer,
        { lineNumber: pos.lineNumber, column: n + 1 },
        "normal",
      ),
    };
  },
});
