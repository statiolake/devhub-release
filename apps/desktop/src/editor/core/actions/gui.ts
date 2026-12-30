/**
 * The GUI keys (`docs/editor.md` "GUI keys the editor owns" and "GUI clipboard
 * keys").
 * - Paste is `"+P` in normal and visual mode: over the selection it leaves
 *   every register alone, as the GUI keys do not change `""`. In insert and
 *   replace mode the text is put in at every cursor, literally, as `CTRL-R +`,
 *   between two undo breaks.
 * - Copy and write leave visual mode as it is.
 */

import { CLIPBOARD_WORDS } from "../../../model/clipboardWords";
import { eachText, putAtCursors } from "../putText";
import { isVisual } from "../types";
import type { ChangeContext, RegisterValue } from "../context";
import { tabstop } from "../options/indent";
import { ACT_KEYS } from "../keys";
import { offMac, onMac, type EntryKey } from "../entryKeys";
import { defineAction, defineAlias, defineInsertAction } from "../registry";
import { mergeTargets, selectionTarget, targetsValue } from "../targets";

export const guiPaste = defineAlias({
  id: "guiPaste",
  title: CLIPBOARD_WORDS.paste,
  english: "Paste",
  keys: [onMac("<D-v>"), ACT_KEYS.paste],
  modes: ["normal", "visual"],
  to: '"+P',
});

export const guiPasteInsert = defineInsertAction({
  id: "guiPasteInsert",
  keys: [onMac("<D-v>"), offMac("<C-v>"), ACT_KEYS.paste],
  run(ctx) {
    const value = ctx.registers.get("+");
    if (!value) return;
    ctx.breakUndo("edit");
    putAtCursors(ctx, eachText(ctx, value));
    ctx.breakUndo("edit");
  },
});

export const guiSelectAll = defineAction({
  id: "guiSelectAll",
  title: "すべて選択",
  english: "Select All",
  keys: [onMac("<D-a>"), ACT_KEYS.selectAll],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.placeCursors(
      [
        {
          anchor: { lineNumber: 1, column: 1 },
          head: { lineNumber: ctx.buffer.getLineCount(), column: 1 },
        },
      ],
      0,
    );
    ctx.enterMode("visualLine");
  },
});

export const guiWrite = defineAction({
  id: "guiWrite",
  title: "ファイルを保存",
  english: "Save File",
  // Insert mode's `<D-s>` runs this by `<Save>`.
  keys: [
    { keys: "<D-s>", in: ["visual"], on: ["mac"] },
    offMac("<C-s>"),
    ACT_KEYS.save,
  ],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.runEx("w");
  },
});

export const guiSearch = defineAlias({
  id: "guiSearch",
  title: "検索",
  english: "Search",
  // Insert mode's `<D-f>` runs this by `<Find>`.
  keys: [{ keys: "<D-f>", in: ["visual"], on: ["mac"] }, ACT_KEYS.find],
  modes: ["normal", "visual"],
  to: "/",
});

// ---- copy, cut -------------------------------------------------------------------

/**
 * One value each: each cursor's line in normal mode (as `yy` takes them), its
 * selection in visual mode.
 */
function copied(ctx: ChangeContext): RegisterValue {
  const { mode } = ctx;
  if (!isVisual(mode)) {
    return targetsValue(
      ctx.buffer,
      mergeTargets(
        ctx.cursors.cursors.map(({ head }, cursor) => ({
          cursor,
          start: head,
          type: "line",
          lines: { start: head.lineNumber, end: head.lineNumber },
        })),
      ),
    );
  }
  const size = ctx.option(tabstop);
  const targets = ctx.cursors.cursors.map((c) =>
    selectionTarget(ctx.buffer, c, mode, size),
  );
  return targetsValue(ctx.buffer, targets);
}

export const guiCopy = defineAction({
  id: "guiCopy",
  title: CLIPBOARD_WORDS.copy,
  english: "Copy",
  keys: [onMac("<D-c>"), ACT_KEYS.copy],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.registers.toClipboard(copied(ctx));
  },
});

export const guiCut = defineAction({
  id: "guiCut",
  title: CLIPBOARD_WORDS.cut,
  english: "Cut",
  keys: [onMac("<D-x>"), ACT_KEYS.cut],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.registers.toClipboard(copied(ctx));
    if (
      !ctx.feedKeys(
        isVisual(ctx.mode) ? ['"', "_", "d"] : ['"', "_", "d", "d"],
        { noremap: true },
      )
    )
      ctx.fail();
  },
});

// ---- insert mode ------------------------------------------------------------------

/**
 * Its keys there type `CTRL-O` and the act's own key, which normal mode binds
 * on every platform.
 */
const viaOneCommand = (
  id: string,
  act: (typeof ACT_KEYS)[keyof typeof ACT_KEYS],
  chords: readonly EntryKey[],
) =>
  defineInsertAction({
    id,
    keys: [...chords, act],
    run(ctx) {
      ctx.oneNormalCommand([act]);
    },
  });

export const guiWriteInsert = viaOneCommand("guiWriteInsert", ACT_KEYS.save, [
  onMac("<D-s>"),
  offMac("<C-s>"),
]);
export const guiSearchInsert = viaOneCommand("guiSearchInsert", ACT_KEYS.find, [
  onMac("<D-f>"),
  offMac("<C-f>"),
]);
export const guiSelectAllInsert = viaOneCommand(
  "guiSelectAllInsert",
  ACT_KEYS.selectAll,
  [onMac("<D-a>")],
);
export const guiCopyInsert = viaOneCommand("guiCopyInsert", ACT_KEYS.copy, [
  onMac("<D-c>"),
]);
export const guiCutInsert = viaOneCommand("guiCutInsert", ACT_KEYS.cut, [
  onMac("<D-x>"),
]);
