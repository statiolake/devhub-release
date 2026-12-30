/**
 * Rows of words as lines of text in columns, for a command's output buffer
 * (`:lsp info`, an extension's info): each column but the last padded to
 * its widest cell and two spaces, by screen cells (a Japanese word takes
 * two a character), so the columns line up in the Editor's monospace font.
 */

import { blanksTo, cellsOf } from "./text";

/** The cells to a tab's stop, in an output buffer. */
const TAB = 8;

export function columns(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const row of rows)
    row.forEach((cell, at) => {
      widths[at] = Math.max(widths[at] ?? 0, cellsOf(cell, TAB));
    });
  return rows.map((row) =>
    row
      .map((cell, at) =>
        at === row.length - 1
          ? cell
          : cell + blanksTo(widths[at]! + 2, cell, TAB),
      )
      .join("")
      .trimEnd(),
  );
}
