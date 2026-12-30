/**
 * Small changes (`:help x`). Everything but `r` stands for an operator and a
 * motion, as in Vim (each one's `to`), so the count, the register, `.` and
 * every cursor are the operator's.
 *
 * `r<CR>` replaces the characters, and the blanks after them, with one line
 * break ('autoindent'), and the cursor is where `<Esc>` leaves it, one
 * character left of the text. Neovim's stays on the text when that is a single
 * character: what is left of the way its `<Esc>` looks for an indent nothing
 * was typed after, not a rule of `r`.
 */

import { rangeInLine } from "../../../model/rangeInLine";
import { roomAt } from "../cursors";
import { graphemes } from "../../../model/graphemes";
import { charRange } from "../targets";
import { rangeEnd, rangeStart } from "../types";
import { tabAt } from "../options/indent";
import { defineAction, defineAlias } from "../registry";
import { newLineIndent } from "../indents";
import { graphemeStart, nextGrapheme, withoutIndent } from "../text";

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

interface Replaced {
  readonly lineNumber: number;
  readonly startColumn: number;
  readonly endColumn: number;
  readonly times: number;
}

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
    // The break and the line's indent after it ('autoindent'), where text follows.
    const broken = ({ lineNumber, startColumn, endColumn }: Replaced) => {
      const text = ctx.buffer.getLineContent(lineNumber);
      const indent = newLineIndent(ctx, text.slice(0, startColumn - 1));
      return endColumn > text.length ? "\n" : `\n${indent}`;
    };
    // every cursor needs `count` characters; check before any edit
    const ranges = ctx.cursors.cursors.map((cursor, index) => {
      const { lineNumber, column } = cursor.head;
      const text = ctx.buffer.getLineContent(lineNumber);
      let start = column - 1;
      if (start < text.length && graphemeStart(text, start) !== start)
        start = nextGrapheme(text, start);
      if (start >= text.length) return undefined;
      let end = start;
      for (let n = 0; n < count; n++) {
        if (end >= text.length) return undefined;
        end = nextGrapheme(text, end);
      }
      if (lineBreak) end = text.length - withoutIndent(text.slice(end)).length;
      const room = roomAt(ctx.buffer, ctx.cursors, index).end;
      return {
        lineNumber,
        startColumn: start + 1,
        endColumn: Math.min(end + 1, room),
        times: graphemes(text.slice(start, Math.min(end, room - 1))).length,
      };
    });
    if (ranges.some((r) => r === undefined)) {
      ctx.fail();
      return;
    }
    const edits = ranges.flatMap((range, index) => {
      if (range === undefined) return [];
      const { times } = range;
      let tabs = "";
      if (typed === "\t") {
        const at = range.startColumn - 1;
        const before = ctx.buffer.getLineContent(range.lineNumber).slice(0, at);
        for (let n = 0; n < times; n++)
          tabs += tabAt(ctx, before + tabs, at + tabs.length);
      }
      const edit = ctx.edit(
        rangeInLine(range.lineNumber, range.startColumn, range.endColumn),
        lineBreak ? broken(range) : typed === "\t" ? tabs : typed.repeat(times),
      );
      ctx.placeCursor(index, (after) => {
        const end = after.rangeOf(edit);
        return lineBreak
          ? {
              lineNumber: end.endLineNumber,
              column: Math.max(1, end.endColumn - 1),
            }
          : {
              lineNumber: end.endLineNumber,
              column: end.endColumn - typed.length,
            };
      });
      return [edit];
    });
    // A break is typed: `']` is after it, as after what an insert types.
    if (lineBreak)
      ctx.markChanged((after) =>
        edits.flatMap((edit) => {
          const put = after.rangeOf(edit);
          const [start, end] = [rangeStart(put), rangeEnd(put)];
          return [charRange(start, start), charRange(end, end)];
        }),
      );
  },
});
