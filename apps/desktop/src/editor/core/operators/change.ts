/**
 * `c` (`:help c`). `cw` as `ce` is the `w` motion's (`ctx.operator`). A block
 * becomes a cursor per line (`docs/editor.md` "Multiple cursors"); a line too
 * short to reach the block is left out (`reachedBy`).
 */

import type { ChangeContext, OperatorTarget, Placement } from "../context";
import { defineOperator } from "../registry";
import { tabstop } from "../options/indent";
import { reachedBy } from "../targets";
import { indentOf } from "../text";
import { isEmptyRange, rangeStart } from "../types";
import { storeDeleted } from "./delete";

/**
 * Insert mode at the places `placesOf` has of each target, by the target's
 * cursor. A cursor with no target stays where it is; among blocks it is one
 * whose block joined another's, and is that one's.
 */
export function insertAt(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  placesOf: (target: OperatorTarget) => readonly Placement[],
): void {
  const placed = new Map(
    targets.map((target) => [target.cursor, placesOf(target)]),
  );
  if ([...placed.values()].some((places) => places.length > 1)) {
    // a block: all the cursors at once, a cursor for each of its lines
    const all: Placement[] = [];
    let primary = 0;
    ctx.cursors.cursors.forEach((_, index) => {
      if (index === ctx.cursors.primary) primary = all.length;
      all.push(...(placed.get(index) ?? []));
    });
    ctx.placeCursors(all, Math.min(primary, all.length - 1));
  } else {
    for (const [index, places] of placed) ctx.placeCursor(index, places[0]);
  }
  ctx.startInsert();
}

export const changeOperator = defineOperator({
  id: "change",
  keys: ["c"],
  stores: true,
  inserts: true,
  run(ctx, targets) {
    storeDeleted(ctx, targets);
    insertAt(ctx, targets, (target) => {
      const places: Placement[] = [];
      if (target.type === "char") {
        ctx.edit(target.range, "");
        places.push(rangeStart(target.range));
      } else if (target.type === "block") {
        for (const range of reachedBy(
          ctx.buffer,
          target,
          ctx.option(tabstop),
        )) {
          if (!isEmptyRange(range)) ctx.edit(range, "");
          places.push(rangeStart(range));
        }
      } else {
        // 'autoindent' (on, as Neovim's default; `O` carries the indent the
        // same way): the first line's leading blanks stay (`:help cc`).
        const first = ctx.buffer.getLineContent(target.lines.start);
        const indent = indentOf(first).length;
        ctx.edit(
          {
            startLineNumber: target.lines.start,
            startColumn: indent + 1,
            endLineNumber: target.lines.end,
            endColumn: ctx.buffer.getLineMaxColumn(target.lines.end),
          },
          "",
        );
        places.push({ lineNumber: target.lines.start, column: indent + 1 });
      }
      return places;
    });
  },
});
