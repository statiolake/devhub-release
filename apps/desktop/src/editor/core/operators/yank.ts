/**
 * `y` (`:help y`). The operator doubled (`yy`) leaves the cursors where they
 * are.
 */

import { defineOperator } from "../registry";
import { targetsValue } from "../targets";

export const yankOperator = defineOperator({
  id: "yank",
  keys: ["y"],
  stores: true,
  // A yank changes nothing: `.` repeats the change before it (`xyl.`).
  repeatable: false,
  run(ctx, targets) {
    ctx.registers.yank(ctx.register, targetsValue(ctx.buffer, targets));
    ctx.markChanged(targets);
    for (const { cursor, start, doubled } of targets)
      ctx.placeCursor(
        cursor,
        doubled === true ? ctx.cursors.cursors[cursor].head : start,
      );
  },
});
