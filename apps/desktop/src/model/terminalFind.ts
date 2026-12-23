/**
 * Where a query is on a terminal's rows: read by the pty host over every row
 * its engine keeps (`main/ptyHost/ptyFind.ts`), and by the page over the
 * screen it draws, which marks what is found there. A line that wraps is one
 * line, and each wide character is one character of it.
 */

import { foldCase, nextMatch, type FindOptions } from "./find.js";
import { textAt, type Cell, type Rows } from "./terminalSelection.js";

/** A match, both ends inclusive: a wide character whole. */
export interface FoundAt {
  readonly start: Cell;
  readonly end: Cell;
}

/** The first row of the line row `y` is in. */
export function lineTop(rows: Rows, y: number): number {
  let top = y;
  while (top > 0 && rows.wrapped(top - 1)) top--;
  return top;
}

/** The matches on the line drawn on rows `top`…`bottom`, in order. */
export function foundOnLine(
  rows: Rows,
  top: number,
  bottom: number,
  query: string,
  options: FindOptions,
): FoundAt[] {
  let text = "";
  /** For each row: where its text begins in the line's. */
  const begins: number[] = [];
  for (let y = top; y <= bottom; y++) {
    begins.push(text.length);
    for (let x = 0; x < rows.width; x++) text += textAt(rows, x, y);
  }
  text = text.trimEnd();
  const folded = options.caseSensitive ? text : foldCase(text);
  const wanted = options.caseSensitive ? query : foldCase(query);
  const cellAt = (offset: number): Cell => {
    let row = begins.length - 1;
    while ((begins[row] ?? 0) > offset) row--;
    let at = begins[row] ?? 0;
    for (let x = 0; x < rows.width; x++) {
      at += textAt(rows, x, top + row).length;
      if (at > offset) return { x, y: top + row };
    }
    return { x: rows.width - 1, y: top + row };
  };
  const found: FoundAt[] = [];
  for (
    let at = nextMatch(folded, wanted, options.word, 0);
    at >= 0;
    at = nextMatch(folded, wanted, options.word, at + wanted.length)
  ) {
    const end = cellAt(at + wanted.length - 1);
    found.push({
      start: cellAt(at),
      // The right half of a wide character goes with it.
      end:
        end.x + 1 < rows.width && rows.cell(end.x + 1, end.y) === ""
          ? { x: end.x + 1, y: end.y }
          : end,
    });
  }
  return found;
}

/** Every match on rows `0`…`height - 1`: a screen's. */
export function foundOnRows(
  rows: Rows,
  query: string,
  options: FindOptions,
): FoundAt[] {
  if (query === "") return [];
  const found: FoundAt[] = [];
  for (let top = 0; top < rows.height; ) {
    let bottom = top;
    while (bottom + 1 < rows.height && rows.wrapped(bottom)) bottom++;
    found.push(...foundOnLine(rows, top, bottom, query, options));
    top = bottom + 1;
  }
  return found;
}
