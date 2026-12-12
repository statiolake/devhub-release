/**
 * `c` (`:help c`): delete the targets as `d` does (into `"1` / `"-`), then
 * go on into insert mode at each cursor. A linewise target leaves one line holding
 * only the first line's indent (Vim's 'autoindent', `:help cc`). `cw` as `ce` is the `w` motion's (`ctx.operator`).
 *
 * A block (`:help v_b_c`) goes into insert mode with one cursor per line of
 * the block, at its left edge, so what is typed lands on every line
 * (`docs/editor.md` "Multiple cursors"). A line too short to reach the block
 * is left out, except the block's first line.
 */

import type { Placement } from "../context";
import { defineOperator } from "../registry";
import { isBlank } from "../text";
import { storeDeleted } from "./delete";

export const changeOperator = defineOperator({
  id: "change",
  keys: ["c"],
  run(ctx, targets) {
    storeDeleted(ctx, targets);
    const placed = new Map<number, Placement[]>();
    for (const target of targets) {
      const places: Placement[] = [];
      placed.set(target.cursor, places);
      if (target.type === "char") {
        ctx.edit(target.range, "");
        places.push({
          lineNumber: target.range.startLineNumber,
          column: target.range.startColumn,
        });
      } else if (target.type === "block") {
        target.ranges.forEach((range, i) => {
          const empty =
            range.startLineNumber === range.endLineNumber &&
            range.startColumn === range.endColumn;
          if (empty && i > 0) return;
          if (!empty) ctx.edit(range, "");
          places.push({
            lineNumber: range.startLineNumber,
            column: range.startColumn,
          });
        });
      } else {
        // 'autoindent' (on, as Neovim's default; `O` carries the indent the
        // same way): the first line's leading blanks stay (`:help cc`).
        // A charwise object over whole lines (`ci{`) keeps none.
        const first = ctx.buffer.getLineContent(target.startLine);
        let indent = 0;
        while (
          !target.charwise &&
          indent < first.length &&
          isBlank(first[indent])
        )
          indent++;
        ctx.edit(
          {
            startLineNumber: target.startLine,
            startColumn: indent + 1,
            endLineNumber: target.endLine,
            endColumn: ctx.buffer.getLineMaxColumn(target.endLine),
          },
          "",
        );
        places.push({ lineNumber: target.startLine, column: indent + 1 });
      }
    }
    if ([...placed.values()].some((places) => places.length > 1)) {
      // a block: all the cursors at once, a cursor for each of its lines
      const all: Placement[] = [];
      let primary = 0;
      ctx.cursors.cursors.forEach((cursor, index) => {
        if (index === ctx.cursors.primary) primary = all.length;
        all.push(...(placed.get(index) ?? [cursor.head]));
      });
      ctx.placeCursors(all, primary);
    } else {
      for (const [index, places] of placed) ctx.placeCursor(index, places[0]);
    }
    ctx.startInsert();
  },
});
