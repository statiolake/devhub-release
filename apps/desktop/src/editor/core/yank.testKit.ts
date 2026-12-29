/**
 * `y`, as far as a test of what follows it needs: one value per target, the
 * cursor to the target's start.
 */

import { defineOperator } from "./registry";
import { targetText } from "./targets";

export const yank = defineOperator({
  id: "yank",
  keys: ["y"],
  repeatable: false,
  run(ctx, targets) {
    ctx.registers.yank(ctx.register, {
      type: targets[0].type,
      values: targets.map((t) => targetText(ctx.buffer, t)),
    });
    for (const t of targets) {
      if (t.type === "char") {
        ctx.placeCursor(t.cursor, {
          lineNumber: t.range.startLineNumber,
          column: t.range.startColumn,
        });
      }
    }
  },
});
