/**
 * The GUI keys (`docs/editor.md` "Cmd keys the editor owns"): `<D-v>`
 * paste, `<D-a>` select all, `<D-s>` write, `<D-f>` search, and `<C-n>`
 * `<C-p>` as `j` `k`.
 *
 * - `<D-v>` pastes the system clipboard in every mode, as one undo step. In
 *   normal and visual mode it is `"+P`: before the cursor (a linewise text
 *   above the line), over the selection in visual mode, which leaves every
 *   register alone (the GUI keys do not change `""`), spread over N cursors as
 *   any put (`Clipboard` remembers the split of text DevHub wrote). In insert
 *   and replace mode the text is put in at every cursor, literally, as
 *   `CTRL-R +`, between two undo breaks.
 * - `<D-a>` selects the whole buffer in visual line mode, at one cursor.
 * - `<D-s>` is `:w` (the ex command `write`, F10/E3's), from normal and
 *   visual mode; visual mode stays.
 * - `<D-f>` starts a `/` search (normal and visual mode).
 * - `<C-n>` `<C-p>` are `j` `k` (`:help CTRL-N`, `:help CTRL-P`).
 *
 * - `<D-c>` copies to the system clipboard alone (`Registers.toClipboard`:
 *   `""` and `"0` stay): in normal mode each cursor's line, linewise; in
 *   visual mode each selection, and visual mode stays. N cursors give one
 *   value each, so `<D-v>` (and `"+p`) spreads them again.
 * - `<D-x>` copies so, then deletes into `"_`: the lines (`"_dd`) in normal
 *   mode, the selections (`"_d`) in visual mode.
 * - In insert and replace mode `<D-s>` `<D-f>` `<D-a>` `<D-c>` `<D-x>` are
 *   `CTRL-O` and the key: one normal-mode command (`:w`; a search; the
 *   selection, until its command), then back to the insert.
 */

import type { ChangeContext, RegisterValue } from "../context";
import { tabstop } from "../options/indent";
import { valueText } from "../registers";
import { defineAction, defineAlias, defineInsertAction } from "../registry";
import { selectionTarget, targetText } from "../targets";
import { isVisual } from "../cursors";

export const guiPaste = defineAlias({
  id: "guiPaste",
  keys: ["<D-v>"],
  modes: ["normal", "visual"],
  to: '"+P',
});

export const guiPasteInsert = defineInsertAction({
  id: "guiPasteInsert",
  keys: ["<D-v>"],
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
  keys: ["<D-a>"],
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
  keys: ["<D-s>"],
  // Typed in normal mode `<D-s>` is the page's first: the last picker
  // again (`pickers.ts`). This is what insert mode's `<D-s>` runs.
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.runEx("w");
  },
});

export const guiSearch = defineAlias({
  id: "guiSearch",
  keys: ["<D-f>"],
  // Typed in normal mode `<D-f>` is the page's first: live grep
  // (`pickers.ts`). This is what insert mode's `<D-f>` runs.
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

// ---- <D-c> <D-x> -------------------------------------------------------------------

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
  keys: ["<D-c>"],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.registers.toClipboard(copied(ctx));
  },
});

export const guiCut = defineAction({
  id: "guiCut",
  keys: ["<D-x>"],
  modes: ["normal", "visual"],
  run(ctx) {
    ctx.registers.toClipboard(copied(ctx));
    if (
      !ctx.feedKeys(isVisual(ctx.mode) ? ['"', "_", "d"] : ['"', "_", "d", "d"])
    )
      ctx.fail();
  },
});

// ---- insert mode: CTRL-O and the key ------------------------------------------------

const viaOneCommand = (id: string, key: string) =>
  defineInsertAction({
    id,
    keys: [key],
    run(ctx) {
      ctx.oneNormalCommand([key]);
    },
  });

export const guiWriteInsert = viaOneCommand("guiWriteInsert", "<D-s>");
export const guiSearchInsert = viaOneCommand("guiSearchInsert", "<D-f>");
export const guiSelectAllInsert = viaOneCommand("guiSelectAllInsert", "<D-a>");
export const guiCopyInsert = viaOneCommand("guiCopyInsert", "<D-c>");
export const guiCutInsert = viaOneCommand("guiCutInsert", "<D-x>");
