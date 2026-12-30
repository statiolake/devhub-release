/** Undo, redo and `.` (`docs/editor.md` "Undo, change grouping and `.`"). */

import { offMac, onMac } from "../entryKeys";
import { defineAction, defineInsertAction } from "../registry";

const SYSTEM_UNDO = [onMac("<D-z>"), offMac("<C-z>")];
const SYSTEM_REDO = [onMac("<D-S-z>"), offMac("<C-S-z>")];

export const undoAction = defineAction({
  id: "undo",
  title: "元に戻す",
  english: "Undo",
  keys: ["u", ...SYSTEM_UNDO],
  run: (ctx, count) => ctx.undo(count),
});

export const redoAction = defineAction({
  id: "redo",
  title: "やり直す",
  english: "Redo",
  keys: ["<C-r>", ...SYSTEM_REDO],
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
  keys: SYSTEM_UNDO,
  run: (ctx) => ctx.undo(1),
});

export const redoInInsert = defineInsertAction({
  id: "redoInInsert",
  keys: SYSTEM_REDO,
  run: (ctx) => ctx.redo(1),
});
