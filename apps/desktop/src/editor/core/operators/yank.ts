/**
 * `y` (`:help y`): store the targets, one value per cursor, in `"0` (or the
 * named register), set `'[` `']` to its first and last character, and
 * leave the cursors at the start of what was yanked. The operator doubled
 * (`yy`) leaves them where they are.
 */

import { defineOperator } from "../registry";
import { targetsValue } from "../targets";

export const yankOperator = defineOperator({
  id: "yank",
  keys: ["y"],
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
