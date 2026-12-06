/**
 * A command's structured output (`docs/editor.md`, "The master's decisions", "The command
 * line, messages and status lines"): a listing (`:ls`, `:reg`, `:marks` …)
 * is a table the page draws as one, not text aligned with spaces, and a
 * shell command's output (`:!`) is terminal text the page draws monospace.
 * Either goes with the plain text Vim would print (`Message.text`), which
 * is what a test or a copy reads.
 */

/** One cell: the UI font, unless it is buffer text (`mono`). */
export interface TableCell {
  readonly text: string;
  /** Buffer text (a register's contents, a line's text): the editor's font. */
  readonly mono?: boolean;
  /** Secondary (a buffer name where the others show a line's text). */
  readonly dim?: boolean;
}

export interface TableColumn {
  readonly label: string;
  /** Numbers line up at the end. */
  readonly align?: "start" | "end";
}

export interface TableRow {
  readonly cells: readonly (TableCell | string)[];
  /** The current entry (Vim's `>`, `%`). */
  readonly current?: boolean;
}

export interface Table {
  /** What the panel's header says (`Buffers`, `Registers`). */
  readonly title: string;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly TableRow[];
}

/** A cell as an object. */
export const cellOf = (cell: TableCell | string): TableCell =>
  typeof cell === "string" ? { text: cell } : cell;
