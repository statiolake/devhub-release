/**
 * The GUI keys (`docs/editor.md` "GUI keys the editor owns"): paste, select
 * all, write, search, copy and cut, and `<C-n>` `<C-p>` as `j` `k`.
 *
 * **Keys by platform.** On the Mac each is Command's (`<D-v>` `<D-a>`
 * `<D-s>` `<D-f>` `<D-c>` `<D-x>`; normal mode's `<D-s>` and `<D-f>` are
 * the pickers', `actions/pickers.ts`). On Windows and Linux it is Control's
 * where the mode has no Vim key on it, as an editor with Vim's keys there
 * has them: `<C-s>` write in every mode (insert mode's signature help
 * keeps `<M-i>`), insert and replace mode's `<C-v>` paste and `<C-f>`
 * search. Elsewhere Control's keys stay Vim's (`<C-v>` visual block,
 * `<C-a>` `<C-x>` increment and decrement, `<C-f>` left free for Vim's
 * page down, insert mode's `<C-a>` and `<C-x>` the start of `<C-x><C-o>`,
 * and `<C-c>` cancels everywhere), and the act is
 * done by its own key (`ACT_KEYS`), which every mode binds on every
 * platform: the clipboard's events and the edit menu type it.
 *
 * - Paste puts the system clipboard in every mode, as one undo step. In
 *   normal and visual mode it is `"+P`: before the cursor (a linewise text
 *   above the line), over the selection in visual mode, which leaves every
 *   register alone (the GUI keys do not change `""`), spread over N cursors as
 *   any put (`Clipboard` remembers the split of text DevHub wrote). In insert
 *   and replace mode the text is put in at every cursor, literally, as
 *   `CTRL-R +`, between two undo breaks.
 * - Select all selects the whole buffer in visual line mode, at one cursor.
 * - Write is `:w` (the ex command `write`, F10/E3's), from normal and
 *   visual mode; visual mode stays.
 * - Search starts a `/` search (normal and visual mode).
 * - `<C-n>` `<C-p>` are `j` `k` (`:help CTRL-N`, `:help CTRL-P`).
 *
 * - Copy copies to the system clipboard alone (`Registers.toClipboard`:
 *   `""` and `"0` stay): in normal mode each cursor's line, linewise; in
 *   visual mode each selection, and visual mode stays. N cursors give one
 *   value each, so a paste (and `"+p`) spreads them again.
 * - Cut copies so, then deletes into `"_`: the lines (`"_dd`) in normal
 *   mode, the selections (`"_d`) in visual mode.
 * - In insert and replace mode write, search, select all, copy and cut are
 *   `CTRL-O` and the act's key: one normal-mode command (`:w`; a search;
 *   the selection, until its command), then back to the insert.
 */

import type { ChangeContext, RegisterValue } from "../context";
import { tabstop } from "../options/indent";
import { ACT_KEYS } from "../keys";
import { valueText } from "../registers";
import {
  defineAction,
  defineAlias,
  defineInsertAction,
  offMac,
  onMac,
  type EntryKey,
} from "../registry";
import { selectionTarget, targetText } from "../targets";
import { isVisual } from "../cursors";

export const guiPaste = defineAlias({
  id: "guiPaste",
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
    const each = ctx.registers.forPut(value, ctx.cursors.cursors.length);
    ctx.breakUndo();
    ctx.cursors.cursors.forEach((c, i) => {
      const text = valueText(each[i]);
      if (text === "") return;
      const edit = ctx.edit(
        {
          startLineNumber: c.head.lineNumber,
          startColumn: c.head.column,
          endLineNumber: c.head.lineNumber,
          endColumn: c.head.column,
        },
        text,
      );
      ctx.placeCursor(i, (after) => {
        const end = after.rangeOf(edit);
        return { lineNumber: end.endLineNumber, column: end.endColumn };
      });
    });
    ctx.breakUndo();
  },
});

export const guiSelectAll = defineAction({
  id: "guiSelectAll",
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
  // The Mac's `<D-s>` in normal mode is the last picker again
  // (`pickers.ts`); insert mode's runs this by `<Save>`.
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
  // The Mac's `<D-f>` in normal mode is live grep (`pickers.ts`); insert
  // mode's runs this by `<Find>`.
  keys: [{ keys: "<D-f>", in: ["visual"], on: ["mac"] }, ACT_KEYS.find],
  modes: ["normal", "visual"],
  to: "/",
});

export const nextLine = defineAlias({
  id: "nextLine",
  keys: [],
  modes: ["normal", "visual"],
  to: "j",
});

export const previousLine = defineAlias({
  id: "previousLine",
  keys: [],
  modes: ["normal", "visual"],
  to: "k",
});

// ---- copy, cut -------------------------------------------------------------------

/** Each cursor's line (normal mode) or selection (visual mode), as one value each. */
function copied(ctx: ChangeContext): RegisterValue {
  if (!isVisual(ctx.mode)) {
    return {
      type: "line",
      values: ctx.cursors.cursors.map((c) => [
        ctx.buffer.getLineContent(c.head.lineNumber),
      ]),
    };
  }
  const size = ctx.option(tabstop);
  const mode = ctx.mode as "visual" | "visualLine" | "visualBlock";
  const targets = ctx.cursors.cursors.map((c) =>
    selectionTarget(
      ctx.buffer,
      c.anchor,
      c.head,
      mode,
      size,
      c.wantX === "eol",
    ),
  );
  return {
    type: targets[0].type,
    values: targets.map((t) => targetText(ctx.buffer, t)),
  };
}

export const guiCopy = defineAction({
  id: "guiCopy",
  keys: [onMac("<D-c>"), ACT_KEYS.copy],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.registers.toClipboard(copied(ctx));
  },
});

export const guiCut = defineAction({
  id: "guiCut",
  keys: [onMac("<D-x>"), ACT_KEYS.cut],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.registers.toClipboard(copied(ctx));
    if (
      !ctx.feedKeys(isVisual(ctx.mode) ? ['"', "_", "d"] : ['"', "_", "d", "d"])
    )
      ctx.fail();
  },
});

// ---- insert mode: CTRL-O and the act's key ----------------------------------------

/** Insert mode's `act`: its keys there, and `CTRL-O` with the act's own key (bound in normal mode on every platform). */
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
