/**
 * A command line's paste (`lineEditor.ts`, `docs/keybindings.md` "The
 * command line"): a paste is one line, however it comes. The GUI paste's
 * entries (`guiPaste`, `guiPasteInsert`: their keys on the line's
 * platform, `<Paste>`, and any key the person binds to them) are the
 * line's own here, so the clipboard's event and every key bound to the
 * act go one way: the text the event brought with `<Paste>` (or, for a
 * key, the clipboard, `"+`) is put in as one line (`registerAsLine`).
 *
 * - Insert and replace mode: at every cursor, as `CTRL-R +` would, between
 *   two undo breaks; the cursor after it.
 * - Normal mode: before the cursor, as `P` would, the cursor on its last
 *   character. Visual mode (charwise): in place of the selection, back to
 *   normal mode. A line or block selection is no place for one line: the
 *   paste fails (a beep).
 */

import { guiPaste, guiPasteInsert } from "../core/actions/gui";
import { builtinRegistry } from "../core/builtins";
import { ACT_KEYS } from "../core/keys";
import type { ChangeContext, InsertContext } from "../core/context";
import { registerAsLine } from "../core/cmdline";
import { isVisual } from "../core/cursors";
import { tabstop } from "../core/options/indent";
import { valueText } from "../core/registers";
import {
  defineAction,
  defineAlias,
  defineInsertAction,
  type Entry,
  type Registry,
} from "../core/registry";
import { selectionTarget } from "../core/targets";
import type { Platform } from "../../model/keyNotation";

/**
 * The line's registry on `platform`: the Editor's, with its paste put in
 * as one line. `pasted` is the paste event's text, taken once, when the
 * `<Paste>` it typed is being handled; `undefined` for a key.
 */
export function lineRegistry(
  platform: Platform,
  pasted: () => string | undefined,
): Registry {
  const text = (ctx: ChangeContext | InsertContext): string => {
    const event = pasted();
    if (event !== undefined) return registerAsLine(event);
    const value = ctx.registers.get("+");
    return value === undefined ? "" : registerAsLine(valueText(value));
  };
  const entries: Entry[] = [
    // The same kind and id as the Editor's: a person's binding of it holds.
    defineInsertAction({
      id: guiPasteInsert.id,
      keys: guiPasteInsert.keys,
      ...(guiPasteInsert.modes === undefined
        ? {}
        : { modes: guiPasteInsert.modes }),
      run(ctx) {
        const line = text(ctx);
        if (line === "") return;
        ctx.breakUndo();
        ctx.cursors.cursors.forEach((c, i) => {
          const edit = ctx.edit(
            {
              startLineNumber: c.head.lineNumber,
              startColumn: c.head.column,
              endLineNumber: c.head.lineNumber,
              endColumn: c.head.column,
            },
            line,
          );
          ctx.placeCursor(i, (after) => {
            const end = after.rangeOf(edit);
            return { lineNumber: end.endLineNumber, column: end.endColumn };
          });
        });
        ctx.breakUndo();
      },
    }),
    // The Editor's is an alias of `"+P`, which puts the clipboard's lines:
    // here it is `<Paste>`'s, so a person's binding of it holds too.
    defineAlias({
      id: guiPaste.id,
      title: guiPaste.title,
      english: guiPaste.english,
      keys: [],
      ...(guiPaste.modes === undefined ? {} : { modes: guiPaste.modes }),
      to: ACT_KEYS.paste,
    }),
    defineAction({
      id: "linePaste",
      title: "貼り付け",
      english: "Paste",
      keys: guiPaste.keys,
      ...(guiPaste.modes === undefined ? {} : { modes: guiPaste.modes }),
      run(ctx) {
        if (isVisual(ctx.mode) && ctx.mode !== "visual") {
          ctx.fail();
          return;
        }
        const line = text(ctx);
        if (line === "") return;
        ctx.cursors.cursors.forEach((c, i) => {
          const target =
            ctx.mode === "visual"
              ? selectionTarget(
                  ctx.buffer,
                  c.anchor,
                  c.head,
                  "visual",
                  ctx.option(tabstop),
                  c.wantX === "eol",
                )
              : undefined;
          const range =
            target?.type === "char"
              ? target.range
              : {
                  startLineNumber: c.head.lineNumber,
                  startColumn: c.head.column,
                  endLineNumber: c.head.lineNumber,
                  endColumn: c.head.column,
                };
          const edit = ctx.edit(range, line);
          ctx.placeCursor(i, (after) => {
            const end = after.rangeOf(edit);
            return {
              lineNumber: end.endLineNumber,
              column: Math.max(end.startColumn, end.endColumn - 1),
            };
          });
        });
        if (isVisual(ctx.mode)) ctx.enterMode("normal");
      },
    }),
  ];
  return builtinRegistry(platform).with(entries);
}
