/**
 * The amount of text a visual selection covered (`docs/editor.md` "Undo, change
 * grouping and `.`"; Vim's `resel_VIsual_*` and `redo_VIsual_*`). It is
 * measured before the operator changes the text, and across in screen cells:
 * two letters are as much as one wide character, and a tab is as many as it
 * takes where it stands.
 */

import { lineEnd, lineWithin, type Lines } from "./buffer";
import { blockCells, cellSpan } from "./targets";
import { colOfVcol } from "./text";
import {
  order,
  type Amount,
  type Cursor,
  type Pos,
  type VisualMode,
} from "./types";

export function amountOf(
  lines: Lines,
  cursor: Cursor,
  mode: VisualMode,
  tabSize: number,
): Amount {
  const { anchor, head, wantX } = cursor;
  const [start, end] = order(anchor, head);
  const down = end.lineNumber - start.lineNumber;
  const { left, right } = blockCells(lines, anchor, head, tabSize);
  return {
    mode,
    lines: down,
    columns:
      mode === "visual" && down > 0
        ? cellSpan(lines, end, tabSize).end
        : right - left,
    toEol: wantX === "eol",
  };
}

/**
 * The head of a selection from `from` of `amount`, `times` over (the lines of
 * one of several lines, whose end is a column of its own). A line too short for
 * it is taken with its line break.
 */
export function headOfAmount(
  lines: Lines,
  from: Pos,
  { mode, lines: down, columns, toEol }: Amount,
  tabSize: number,
  times = 1,
): Pos {
  // Of one of a part of one line the count is of its width: it stays on its line.
  const further = mode === "visual" && down === 0 ? 0 : (down + 1) * times - 1;
  const lineNumber = lineWithin(lines, from.lineNumber + further);
  if (mode === "visualLine") return { lineNumber, column: from.column };
  if (toEol) return lineEnd(lines, lineNumber);
  const cell =
    mode === "visual" && down > 0
      ? columns - 1
      : cellSpan(lines, from, tabSize).start + columns * times - 1;
  const text = lines.getLineContent(lineNumber);
  return { lineNumber, column: colOfVcol(text, cell, tabSize).col + 1 };
}
