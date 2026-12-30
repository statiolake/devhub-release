/** A line's indent, as `>` `<` `=` `:>` `:<` set it: whitespace by `editor.insert_spaces` and `editor.tab_width`. */

import { rangeInLine } from "../../model/rangeInLine";
import type { ChangeContext } from "./context";
import { expandtab, tabstop } from "./options/indent";
import { indentOf, indentCells } from "./text";
import { indentAnew, indentOfCells } from "./textFormat";

/**
 * `lines`, in order, each `delta` cells further in or out (`>` `<` `:>` `:<`):
 * they are what changed, whole. Returned: whether the text did change.
 */
export function shiftLines(
  ctx: ChangeContext,
  lines: readonly number[],
  delta: number,
): boolean {
  let changed = false;
  for (const line of lines) if (shiftIndent(ctx, line, delta)) changed = true;
  ctx.markChanged([
    { type: "line", lines: { start: lines[0], end: lines[lines.length - 1] } },
  ]);
  return changed;
}

/** The last multiple of `width` cells before `cells`: the indent one level out, 0 at the edge. */
export const stopBefore = (cells: number, width: number): number =>
  Math.max(0, Math.ceil(cells / width) - 1) * width;

/** Line `lineNumber`'s indent `delta` cells wider or narrower, and whether that changed it; an empty line stays empty (a blank one is shifted). */
function shiftIndent(
  ctx: ChangeContext,
  lineNumber: number,
  delta: number,
): boolean {
  const text = ctx.buffer.getLineContent(lineNumber);
  if (text === "") return false;
  const cells = indentCells(text, ctx.option(tabstop));
  return setIndent(ctx, lineNumber, cells + delta) !== indentOf(text);
}

/** The indent of a new line that goes on from `text` ('autoindent'): as wide as `text`'s, written by the settings. */
export const newLineIndent = (
  ctx: Pick<ChangeContext, "option">,
  text: string,
): string =>
  indentAnew(text, {
    tabSize: ctx.option(tabstop),
    insertSpaces: ctx.option(expandtab),
  });

export function setIndent(
  ctx: Pick<ChangeContext, "buffer" | "edit" | "option">,
  lineNumber: number,
  cells: number,
): string {
  const next = indentOfCells(
    Math.max(0, cells),
    ctx.option(tabstop),
    ctx.option(expandtab),
  );
  writeIndent(ctx, lineNumber, next);
  return next;
}

export function writeIndent(
  ctx: Pick<ChangeContext, "buffer" | "edit">,
  lineNumber: number,
  next: string,
): void {
  const indent = indentOf(ctx.buffer.getLineContent(lineNumber));
  if (next !== indent)
    ctx.edit(rangeInLine(lineNumber, 1, indent.length + 1), next);
}
