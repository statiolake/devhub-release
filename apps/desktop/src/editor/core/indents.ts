/** A line's indent, as `>` `<` `=` `:>` `:<` set it: whitespace by `editor.insert_spaces` and `editor.tab_width`. */

import { changesLines } from "./actions/marks";
import type { ChangeContext } from "./context";
import { expandtab, tabstop } from "./options/indent";
import { indentOf, vcolOf } from "./text";
import { indentOfCells } from "./textFormat";

/** `lines`, in order, each `delta` cells further in or out (`>` `<` `:>` `:<`): they are what changed, whole. */
export function shiftLines(
  ctx: ChangeContext,
  lines: readonly number[],
  delta: number,
): void {
  let changed = false;
  for (const line of lines) changed = shiftIndent(ctx, line, delta) || changed;
  if (changed) changesLines(ctx, lines[0], lines[lines.length - 1]);
}

/** Line `lineNumber`'s indent `delta` cells wider or narrower, if that changes it; an empty line stays empty (a blank one is shifted). */
function shiftIndent(
  ctx: ChangeContext,
  lineNumber: number,
  delta: number,
): boolean {
  const text = ctx.buffer.getLineContent(lineNumber);
  if (text === "") return false;
  const cells = vcolOf(text, indentOf(text).length, ctx.option(tabstop));
  return setIndent(ctx, lineNumber, cells + delta);
}

/** Line `lineNumber`'s indent `cells` wide; no edit, and false, when it is already that. */
export function setIndent(
  ctx: ChangeContext,
  lineNumber: number,
  cells: number,
): boolean {
  const indent = indentOf(ctx.buffer.getLineContent(lineNumber));
  const next = indentOfCells(
    Math.max(0, cells),
    ctx.option(tabstop),
    ctx.option(expandtab),
  );
  if (next === indent) return false;
  ctx.edit(
    {
      startLineNumber: lineNumber,
      startColumn: 1,
      endLineNumber: lineNumber,
      endColumn: indent.length + 1,
    },
    next,
  );
  return true;
}
