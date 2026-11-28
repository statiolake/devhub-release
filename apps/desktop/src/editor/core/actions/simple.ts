/**
 * Small changes (`:help x`): `x X <Del> s S r r<CR> C D Y`. Everything but
 * `r` stands for an operator and a motion, as in Vim (`x` is `dl`, `X` is
 * `dh`, `s` is `cl`, `S` is `cc`, `C` is `c$`, `D` is `d$`, `Y` is `yy`), so
 * the count, the register, `.` and every cursor are the operator's. In
 * visual mode `x` and `<Del>` are `d`, and `s` is `c`.
 *
 * `r{char}` replaces `count` characters from the cursor with `char`, and
 * fails (as Vim beeps) where any cursor has fewer than `count` characters
 * left on its line. `r<CR>` replaces them with one line break. The cursor
 * ends on the last replaced character (`r<CR>`: at the start of the new
 * line).
 */

import { defineAction, defineAlias } from "../registry";
import { graphemes } from "../text";

export const deleteChar = defineAlias({
  id: "deleteChar",
  keys: ["x"],
  to: "dl",
});

export const deleteSelection = defineAlias({
  id: "deleteSelection",
  keys: ["x"],
  modes: ["visual"],
  to: "d",
});

export const deleteCharBefore = defineAlias({
  id: "deleteCharBefore",
  keys: ["X"],
  to: "dh",
});

export const deleteKey = defineAlias({
  id: "deleteKey",
  keys: ["<Del>"],
  to: "dl",
});

export const deleteKeySelection = defineAlias({
  id: "deleteKeySelection",
  keys: ["<Del>"],
  modes: ["visual"],
  to: "d",
});

export const substituteChar = defineAlias({
  id: "substituteChar",
  keys: ["s"],
  to: "cl",
});

export const substituteSelection = defineAlias({
  id: "substituteSelection",
  keys: ["s"],
  modes: ["visual"],
  to: "c",
});

export const substituteLine = defineAlias({
  id: "substituteLine",
  keys: ["S"],
  to: "cc",
});

export const changeToEnd = defineAlias({
  id: "changeToEnd",
  keys: ["C"],
  to: "c$",
});

export const deleteToEnd = defineAlias({
  id: "deleteToEnd",
  keys: ["D"],
  to: "d$",
});

export const yankLine = defineAlias({
  id: "yankLine",
  keys: ["Y"],
  to: "yy",
});

export const replaceChar = defineAction({
  id: "replaceChar",
  keys: ["r"],
  repeatable: true,
  chars: 1,
  run(ctx, count) {
    const typed = ctx.chars[0];
    if (typed === undefined || typed === "") {
      ctx.fail();
      return;
    }
    const lineBreak = typed === "\r";
    // every cursor needs `count` characters; check before any edit
    const ranges = ctx.cursors.cursors.map((cursor) => {
      const { lineNumber, column } = cursor.head;
      const text = ctx.buffer.getLineContent(lineNumber);
      const units = graphemes(text);
      const first = units.findIndex((g) => g.index >= column - 1);
      if (first < 0 || first + count > units.length) return undefined;
      const last = first + count;
      return {
        lineNumber,
        startColumn: units[first].index + 1,
        endColumn:
          last < units.length ? units[last].index + 1 : text.length + 1,
      };
    });
    if (ranges.some((r) => r === undefined)) {
      ctx.fail();
      return;
    }
    ranges.forEach((range, index) => {
      if (range === undefined) return;
      const edit = ctx.edit(
        {
          startLineNumber: range.lineNumber,
          startColumn: range.startColumn,
          endLineNumber: range.lineNumber,
          endColumn: range.endColumn,
        },
        lineBreak ? "\n" : typed.repeat(count),
      );
      ctx.placeCursor(index, (after) => {
        const end = after.rangeOf(edit);
        return lineBreak
          ? { lineNumber: end.startLineNumber + 1, column: 1 }
          : {
              lineNumber: end.endLineNumber,
              column: end.endColumn - typed.length,
            };
      });
    });
  },
});
