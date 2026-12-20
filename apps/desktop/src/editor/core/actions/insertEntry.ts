/**
 * Entering insert mode (`:help inserting`): `i a I A gI o O`. A count types
 * the insert that many times (`3ix<Esc>`), in one undo step. `gi` starts at
 * the `'^` mark, where insert mode last stopped.
 */

import type { ChangeContext } from "../context";
import { defineAction } from "../registry";
import { clampPos } from "../cursors";
import { marks } from "./marks";
import { isBlank, nextGrapheme } from "../text";
import { formatSettings } from "../options/formatoptions";
import { continueLeaders, leadersAt } from "../insert/wrap";

/** Put every cursor at the column `columnOf` gives for its line. */
function placeAtColumn(
  ctx: ChangeContext,
  columnOf: (text: string) => number,
): void {
  ctx.cursors.cursors.forEach((cursor, index) => {
    const { lineNumber } = cursor.head;
    ctx.placeCursor(index, {
      lineNumber,
      column: columnOf(ctx.buffer.getLineContent(lineNumber)),
    });
  });
}

function indentLength(text: string): number {
  let n = 0;
  while (n < text.length && isBlank(text[n])) n++;
  return n;
}

export const insertBefore = defineAction({
  id: "insertBefore",
  title: "カーソルの前から挿入",
  english: "Insert Before Cursor",
  keys: ["i"],
  repeatable: true,
  run(ctx, count) {
    ctx.startInsert({ count });
  },
});

export const appendAfter = defineAction({
  id: "appendAfter",
  title: "カーソルの後ろから挿入",
  english: "Append After Cursor",
  keys: ["a"],
  repeatable: true,
  run(ctx, count) {
    ctx.cursors.cursors.forEach((cursor, index) => {
      const { lineNumber, column } = cursor.head;
      const text = ctx.buffer.getLineContent(lineNumber);
      ctx.placeCursor(index, {
        lineNumber,
        column: nextGrapheme(text, column - 1) + 1,
      });
    });
    ctx.startInsert({ count });
  },
});

export const insertFirstNonBlank = defineAction({
  id: "insertFirstNonBlank",
  title: "行の最初の空白以外の文字の前から挿入",
  english: "Insert at First Non-Blank",
  keys: ["I"],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, (text) => indentLength(text) + 1);
    ctx.startInsert({ count });
  },
});

export const insertColumnOne = defineAction({
  id: "insertColumnOne",
  title: "行頭から挿入",
  english: "Insert at Column One",
  keys: [],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, () => 1);
    ctx.startInsert({ count });
  },
});

/** `gi`: insert where insert mode stopped last (`'^`), as `i` where there is none. */
export const insertAtLastStop = defineAction({
  id: "insertAtLastStop",
  title: "前回挿入をやめた位置から挿入",
  english: "Insert Where Insert Last Stopped",
  keys: ["gi"],
  repeatable: true,
  run(ctx, count) {
    const stop = ctx.get(marks).get("^");
    if (stop) {
      ctx.placeCursors([clampPos(ctx.buffer, stop, "insert")], 0);
    }
    ctx.startInsert({ count });
  },
});

export const appendAtEnd = defineAction({
  id: "appendAtEnd",
  title: "行末から挿入",
  english: "Append at Line End",
  keys: ["A"],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, (text) => text.length + 1);
    ctx.startInsert({ count });
  },
});

/**
 * `o`: from the line end, the host's newline opens the line (indent
 * included); with `editor.comment_leader_on_open` a line comment's leader
 * starts it (`insert/wrap.ts`).
 */
export const openBelow = defineAction({
  id: "openBelow",
  title: "下に行を開いて挿入",
  english: "Open Line Below",
  keys: ["o"],
  repeatable: true,
  run(ctx, count) {
    placeAtColumn(ctx, (text) => text.length + 1);
    ctx.startInsert({
      count,
      beforeEach: (insert) => {
        const leaders = formatSettings(insert).leaderOnOpen
          ? leadersAt(
              insert,
              insert.insert.cursors().cursors.map((c) => c.head),
            )
          : [];
        insert.insert.newline();
        continueLeaders(insert, leaders);
      },
    });
  },
});

/**
 * `O`: the host's newline can only open a line below, so the line above is
 * opened by an edit at the line start carrying the line's own indent (Vim's
 * 'autoindent'). A count's repetitions are a newline after the text typed,
 * as Vim's (`3Ox` makes three lines, the cursor on the last). With
 * `editor.comment_leader_on_open` the opened line starts with the leader of
 * a line comment it opens above (and the repetitions, as `o`'s).
 */
export const openAbove = defineAction({
  id: "openAbove",
  title: "上に行を開いて挿入",
  english: "Open Line Above",
  keys: ["O"],
  repeatable: true,
  run(ctx, count) {
    ctx.startInsert({
      count,
      beforeEach: (insert, repetition) => {
        const onOpen = formatSettings(insert).leaderOnOpen;
        if (repetition > 0) {
          const leaders = onOpen
            ? leadersAt(
                insert,
                insert.insert.cursors().cursors.map((c) => c.head),
              )
            : [];
          insert.insert.newline();
          continueLeaders(insert, leaders);
          return;
        }
        insert.cursors.cursors.forEach((cursor, index) => {
          const { lineNumber } = cursor.head;
          const text = insert.buffer.getLineContent(lineNumber);
          const indent = text.slice(0, indentLength(text));
          const leader = onOpen
            ? leadersAt(insert, [{ lineNumber, column: text.length + 1 }])[0]
            : undefined;
          const opened = indent + (leader ?? "");
          const ref = insert.edit(
            {
              startLineNumber: lineNumber,
              startColumn: 1,
              endLineNumber: lineNumber,
              endColumn: 1,
            },
            opened + "\n",
          );
          insert.placeCursor(index, (after) => ({
            lineNumber: after.rangeOf(ref).startLineNumber,
            column: opened.length + 1,
          }));
        });
      },
    });
  },
});
