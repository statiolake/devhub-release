/**
 * A Markdown table of an answer, as text another program reads as a table
 * (`docs/agent-gui.md`, "Tables copy as CSV"). Read off the drawn table rather
 * than the Markdown, so a formula is as it was typeset.
 */

export function tableTexts(table: HTMLTableElement): string[][] {
  return [...table.rows].map((row) =>
    [...row.cells].map((cell) => (cell.textContent ?? "").trim()),
  );
}

function csvField(text: string): string {
  return /[",\r\n]|^\s|\s$/u.test(text)
    ? `"${text.replace(/"/gu, '""')}"`
    : text;
}

/** RFC 4180, and a space at a field's end quoted too. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n");
}

/** `rows` as TSV: a tab or a line break inside a cell is a space. */
export function toTsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) =>
      row.map((cell) => cell.replace(/[\t\r\n]+/gu, " ")).join("\t"),
    )
    .join("\n");
}
