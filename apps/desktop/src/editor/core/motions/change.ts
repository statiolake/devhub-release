/**
 * `]c` `[c`: the start of the next and the previous change against git's
 * index, per cursor (`gitLines.ts`). Stock Neovim's keys for the changes of
 * a diff, here for the ones marked beside the text. A count goes that many
 * on, and they wrap at the ends of the buffer, as `]d` does.
 */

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
      return { pos: { lineNumber: at, column: 1 }, type: "exclusive" };
    },
  });
}

export const nextChange = relative("nextChange", "]c", 1);
export const previousChange = relative("previousChange", "[c", -1);
