/**
 * Undo, redo and `.` (`docs/editor.md` "Undo, change grouping and `.`"). A
 * command is one undo step across all its cursors; `u` puts back the cursors
 * the change started from, `CTRL-R` those it left. A count repeats them.
 * `Cmd+Z` / `Shift+Cmd+Z` are `u` / `CTRL-R` outside insert mode and
 * Monaco's undo inside it.
 */

import {
  MODIFIABLE_OFF,
  type ChangeContext,
  type InsertContext,
} from "../context";
import { defineAction, defineInsertAction } from "../registry";

function undo(ctx: ChangeContext | InsertContext, count: number): void {
  if (!ctx.modifiable) {
    ctx.error(MODIFIABLE_OFF);
    return;
  }
  if (ctx.undo(count) === 0) {
    ctx.message("Already at oldest change");
    ctx.fail();
  }
}

function redo(ctx: ChangeContext | InsertContext, count: number): void {
  if (!ctx.modifiable) {
    ctx.error(MODIFIABLE_OFF);
    return;
  }
  if (ctx.redo(count) === 0) {
    ctx.message("Already at newest change");
    ctx.fail();
  }
}

export const undoAction = defineAction({
  id: "undo",
  keys: ["u", "<D-z>"],
  run: (ctx, count) => undo(ctx, count),
});

export const redoAction = defineAction({
  id: "redo",
  keys: ["<C-r>", "<D-S-z>"],
  run: (ctx, count) => redo(ctx, count),
});

export const repeatChange = defineAction({
  id: "repeat",
  keys: ["."],
  run(ctx) {
    if (!ctx.repeatLast(ctx.count)) ctx.fail();
  },
});

export const undoInInsert = defineInsertAction({
  id: "undoInInsert",
  keys: ["<D-z>"],
  run: (ctx) => undo(ctx, 1),
});

export const redoInInsert = defineInsertAction({
  id: "redoInInsert",
  keys: ["<D-S-z>"],
  run: (ctx) => redo(ctx, 1),
});
