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

import { tabAt } from "../options/indent";
import { defineAction, defineAlias } from "../registry";
import { graphemeStart, nextGrapheme } from "../text";

export const deleteChar = defineAlias({
  id: "deleteChar",
  title: "カーソル位置の文字を削除",
  english: "Delete Character",
  keys: ["x"],
  to: "dl",
});

export const deleteSelection = defineAlias({
  id: "deleteSelection",
  title: "選択範囲を削除",
  english: "Delete Selection",
  keys: ["x"],
  modes: ["visual"],
  to: "d",
});

export const deleteCharBefore = defineAlias({
  id: "deleteCharBefore",
  title: "カーソルの前の文字を削除",
  english: "Delete Character Before Cursor",
  keys: ["X"],
  to: "dh",
});

export const deleteKey = defineAlias({
  id: "deleteKey",
  title: "カーソル位置の文字を削除（Delete キー）",
  english: "Delete Character (Delete Key)",
  keys: ["<Del>"],
  to: "dl",
});

export const deleteKeySelection = defineAlias({
  id: "deleteKeySelection",
  title: "選択範囲を削除（Delete キー）",
  english: "Delete Selection (Delete Key)",
  keys: ["<Del>"],
  modes: ["visual"],
  to: "d",
});

export const substituteChar = defineAlias({
  id: "substituteChar",
  title: "文字を消して挿入",
  english: "Substitute Character",
  keys: ["s"],
  to: "cl",
});

export const substituteSelection = defineAlias({
  id: "substituteSelection",
  title: "選択範囲を消して挿入",
  english: "Substitute Selection",
  keys: ["s"],
  modes: ["visual"],
  to: "c",
});

export const substituteLine = defineAlias({
  id: "substituteLine",
  title: "行を消して挿入",
  english: "Substitute Line",
  keys: ["S"],
  to: "cc",
});

export const changeToEnd = defineAlias({
  id: "changeToEnd",
  title: "行末までを消して挿入",
  english: "Change to Line End",
  keys: ["C"],
  to: "c$",
});

export const deleteToEnd = defineAlias({
  id: "deleteToEnd",
  title: "行末までを削除",
  english: "Delete to Line End",
  keys: ["D"],
  to: "d$",
});

export const yankToLineEnd = defineAlias({
  id: "yankToLineEnd",
  title: "行末までをヤンク",
  english: "Yank to Line End",
  keys: ["Y"],
  to: "y$",
});

export const replaceChar = defineAction({
  id: "replaceChar",
  title: "カーソル位置の文字を置き換える",
  english: "Replace Character",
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
      // The first grapheme at the cursor or after it, and `count` of them.
      let start = column - 1;
      if (start < text.length && graphemeStart(text, start) !== start)
        start = nextGrapheme(text, start);
      if (start >= text.length) return undefined;
      let end = start;
      for (let n = 0; n < count; n++) {
        if (end >= text.length) return undefined;
        end = nextGrapheme(text, end);
      }
      return { lineNumber, startColumn: start + 1, endColumn: end + 1 };
    });
    if (ranges.some((r) => r === undefined)) {
      ctx.fail();
      return;
    }
    ranges.forEach((range, index) => {
      if (range === undefined) return;
      let tabs = "";
      if (typed === "\t") {
        const at = range.startColumn - 1;
        const before = ctx.buffer.getLineContent(range.lineNumber).slice(0, at);
        for (let n = 0; n < count; n++)
          tabs += tabAt(ctx, before + tabs, at + tabs.length);
      }
      const edit = ctx.edit(
        {
          startLineNumber: range.lineNumber,
          startColumn: range.startColumn,
          endLineNumber: range.lineNumber,
          endColumn: range.endColumn,
        },
        lineBreak ? "\n" : typed === "\t" ? tabs : typed.repeat(count),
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
