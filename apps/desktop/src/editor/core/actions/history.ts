/**
 * Undo, redo and `.` (`docs/editor.md` "Undo, change grouping and `.`"). A
 * command is one undo step across all its cursors; `u` puts back the cursors
 * the change started from, `CTRL-R` those it left. A count repeats them.
 * `Cmd+Z` / `Shift+Cmd+Z` on the Mac, `Ctrl+Z` / `Shift+Ctrl+Z` on Windows
 * and Linux (Control's `z` is no key of Vim's in a GUI), are `u` / `CTRL-R`
 * outside insert mode and Monaco's undo inside it.
 */

import {
  MODIFIABLE_OFF,
  type ChangeContext,
  type InsertContext,
} from "../context";
import { offMac, onMac } from "../entryKeys";
import { defineAction, defineInsertAction } from "../registry";

function undo(ctx: ChangeContext | InsertContext, count: number): void {
  if (!ctx.modifiable) {
    ctx.error(MODIFIABLE_OFF);
    return;
  }
  // Nothing older: the key does nothing (and fails, for a macro).
  if (ctx.undo(count) === 0) ctx.fail();
}

function redo(ctx: ChangeContext | InsertContext, count: number): void {
  if (!ctx.modifiable) {
    ctx.error(MODIFIABLE_OFF);
    return;
  }
  if (ctx.redo(count) === 0) ctx.fail();
}

export const undoAction = defineAction({
  id: "undo",
  title: "元に戻す",
  english: "Undo",
  keys: ["u", onMac("<D-z>"), offMac("<C-z>")],
  run: (ctx, count) => undo(ctx, count),
});

export const redoAction = defineAction({
  id: "redo",
  title: "やり直す",
  english: "Redo",
  keys: ["<C-r>", onMac("<D-S-z>"), offMac("<C-S-z>")],
  run: (ctx, count) => redo(ctx, count),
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
  run: (ctx) => undo(ctx, 1),
});

export const redoInInsert = defineInsertAction({
  id: "redoInInsert",
  keys: [onMac("<D-S-z>"), offMac("<C-S-z>")],
  run: (ctx) => redo(ctx, 1),
});
