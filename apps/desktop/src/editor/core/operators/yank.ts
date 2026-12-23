/**
 * `y` (`:help y`): store the targets, one value per cursor, in `"0` (or the
 * named register), set `'[` `']` to its first and last character, and
 * leave the cursors at the start of what was yanked.
 */

import { setChangeMarks } from "../actions/marks";
import { defineOperator } from "../registry";
import { targetText } from "../targets";

export const yankOperator = defineOperator({
  id: "yank",
  keys: ["y"],
  // A yank changes nothing: `.` repeats the change before it (`xyl.`).
  repeatable: false,
  run(ctx, targets) {
    ctx.registers.yank(ctx.register, {
      type: targets[0].type,
      values: targets.map((t) => targetText(ctx.buffer, t)),
    });
    setChangeMarks(ctx, targets);
    for (const { cursor, start } of targets) ctx.placeCursor(cursor, start);
  },
});
