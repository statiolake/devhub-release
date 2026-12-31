/** `]c` `[c` (`docs/editor.md` "Git: what changed"), per cursor. */

import { changesOr, lineOf } from "../gitLines";
import { defineMotion } from "../registry";
import { stopFrom } from "../stops";

function relative(id: string, key: string, direction: 1 | -1) {
  return defineMotion({
    id,
    keys: [key],
    type: "exclusive",
    jump: true,
    run(ctx, cursor, count) {
      const changes = changesOr(ctx);
      if (changes === undefined) return undefined;
      const lines = changes.map(lineOf);
      const at = stopFrom(
        lines,
        cursor.head.lineNumber,
        direction,
        count,
        (a, b) => a - b,
      );
      return { pos: { lineNumber: at, column: 1 } };
    },
  });
}

export const nextChange = relative("nextChange", "]c", 1);
export const previousChange = relative("previousChange", "[c", -1);
