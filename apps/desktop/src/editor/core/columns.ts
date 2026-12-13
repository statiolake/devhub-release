/**
 * Rows of words as lines of text in columns, for a command's output buffer
 * (`:lsp info`, an extension's info): each column but the last padded to
 * its widest cell and two spaces, by screen cells (a Japanese word takes
 * two a character), so the columns line up in the Editor's monospace font.
 */

import { vcolOf } from "./text";

/** The cells `text` takes on screen. */
function widthOf(text: string): number {
  return vcolOf(text, text.length, 8);
}

/** `rows` as lines whose columns line up; trailing blanks trimmed. */
export function columns(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const row of rows)
    row.forEach((cell, at) => {
      widths[at] = Math.max(widths[at] ?? 0, widthOf(cell));
    });
  return rows.map((row) =>
    row
      .map((cell, at) =>
        at === row.length - 1
          ? cell
          : cell + " ".repeat(widths[at]! - widthOf(cell) + 2),
      )
      .join("")
      .trimEnd(),
  );
}
