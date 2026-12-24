/**
 * Undo, redo and `.` (`docs/editor.md` "Undo, change grouping and `.`"). A
 * command is one undo step across all its cursors; `u` puts back the cursors
 * the change started from, `CTRL-R` those it left. A count repeats them.
 * `Cmd+Z` / `Shift+Cmd+Z` on the Mac, `Ctrl+Z` / `Shift+Ctrl+Z` on Windows
 * and Linux (Control's `z` is no key of Vim's in a GUI), are `u` / `CTRL-R`
 * outside insert mode and Monaco's undo inside it.
 */

import { offMac, onMac } from "../entryKeys";
import { defineAction, defineInsertAction } from "../registry";

export const undoAction = defineAction({
  id: "undo",
  title: "元に戻す",
  english: "Undo",
  keys: ["u", onMac("<D-z>"), offMac("<C-z>")],
  run: (ctx, count) => ctx.undo(count),
});

export const redoAction = defineAction({
  id: "redo",
  title: "やり直す",
  english: "Redo",
  keys: ["<C-r>", onMac("<D-S-z>"), offMac("<C-S-z>")],
  run: (ctx, count) => ctx.redo(count),
});

export const repeatChange = defineAction({
  id: "repeat",
  title: "直前の変更を繰り返す",
  english: "Repeat Last Change",
  keys: ["."],
  run(ctx) {
    if (!ctx.repeatLast(ctx.count)) ctx.fail();
  },
});

export const undoInInsert = defineInsertAction({
  id: "undoInInsert",
  keys: [onMac("<D-z>"), offMac("<C-z>")],
  run: (ctx) => ctx.undo(1),
});

export const redoInInsert = defineInsertAction({
  id: "redoInInsert",
  keys: [onMac("<D-S-z>"), offMac("<C-S-z>")],
  run: (ctx) => ctx.redo(1),
});
