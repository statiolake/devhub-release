/**
 * The buffer's indentation (`:set editor.tab_width / editor.indent_width / editor.insert_spaces`): the model's own indent options
 * (`TextBuffer.getOptions`), not values of the engine's. `editor.indent_width`
 * follows `editor.tab_width` until it is set, as Monaco's `indentSize: "tabSize"`
 * (Vim's `sw=0`).
 */

import type { CommandContext } from "../context";
import { defineOption } from "../registry";
import { cellsAt, vcolOf } from "../text";

export const tabstop = defineOption<number>({
  setting: "editor.tab_width",
  backing: "tabSize",
});

export const shiftwidth = defineOption<number>({
  setting: "editor.indent_width",
  backing: "indentSize",
});

export const expandtab = defineOption<boolean>({
  setting: "editor.insert_spaces",
  backing: "insertSpaces",
});

/** What a tab typed at the offset `at` of `line` puts in: a tab, or spaces to the next indent stop. */
export function tabAt(
  ctx: Pick<CommandContext, "option">,
  line: string,
  at: number,
): string {
  if (!ctx.option(expandtab)) return "\t";
  const width = ctx.option(shiftwidth);
  return " ".repeat(
    cellsAt("\t", vcolOf(line, at, ctx.option(tabstop)), width),
  );
}
