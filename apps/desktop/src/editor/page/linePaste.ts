/**
 * A command line's paste is one line (`docs/keybindings.md` "The command
 * line"). The GUI paste's entries (`guiPaste`, `guiPasteInsert`) are the line's
 * own here, so the clipboard's event and every key bound to the act go one way.
 *
 * In visual mode it takes the place of a charwise selection; a line or block
 * selection is no place for one line: the paste fails (a beep).
 */

import { putAtCursors } from "../core/putText";
import { isVisual, range } from "../core/types";
import { guiPaste, guiPasteInsert } from "../core/actions/gui";
import { builtinRegistry } from "../core/builtins";
import { ACT_KEYS } from "../core/keys";
import type { ChangeContext, InsertContext } from "../core/context";
import { registerAsLine } from "../core/cmdline";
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
 * `pasted` is the paste event's text, taken once, when the `<Paste>` it typed
 * is being handled; `undefined` for a key.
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
        ctx.breakUndo("edit");
        putAtCursors(ctx, () => line);
        ctx.breakUndo("edit");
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
      title: guiPaste.title,
      english: guiPaste.english,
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
              ? selectionTarget(ctx.buffer, c, "visual", ctx.option(tabstop))
              : undefined;
          const over =
            target?.type === "char" ? target.range : range(c.head, c.head);
          const edit = ctx.edit(over, line);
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
