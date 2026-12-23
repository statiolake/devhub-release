/**
 * The keys of rows with a cursor, one table for every list DevHub draws in
 * the Editor: the file tree, and an extension page's list, table and form.
 * What a row's opening, closing and `<CR>` do is each one's own.
 *
 * - `j k`, the arrows, `gg G`, `<C-d> <C-u>` move, each with a count (`3j`,
 *   `2G`; the rows of a half page). Past an end they stop at it, and beep
 *   where there is nowhere to go, as in a buffer.
 * - `l` `<Right>` opens a row, then goes to its first; on a row with none
 *   under it, it goes into the row. `h` `<Left>` closes it, else goes up to
 *   the row it is under. `za` opens or closes it, and so do `<CR>` `o`,
 *   which activate a row with none under it.
 */

import type { Key } from "../core/types";

/** What `key` makes of the count typed so far, or `undefined`: it is no digit of one. */
export function countTyped(count: string, key: Key): string | undefined {
  return /^[1-9]$/u.test(key) || (key === "0" && count !== "")
    ? count + key
    : undefined;
}

export function countOf(count: string): number | undefined {
  return count === "" ? undefined : Number.parseInt(count, 10);
}

/** Whether `key` begins a longer one of these keys (`gg`, `za`). */
export function beginsRowKey(key: Key): boolean {
  return key === "g" || key === "z";
}

/** The rows, the cursor's among them (-1: none has it), and what half a page of them is. */
export interface RowsAt {
  readonly length: number;
  readonly at: number;
  readonly halfPage: number;
}

export type RowMove =
  /** The cursor to row `to`; `by`: a half page, which the view scrolls by too. */
  | { readonly kind: "to"; readonly to: number; readonly by?: number }
  | { readonly kind: "beep" };

const BEEP = { kind: "beep" } as const;

/** Where `keys` move the cursor, or `undefined`: they move none. */
export function rowMove(
  keys: readonly Key[],
  count: number | undefined,
  { length, at, halfPage }: RowsAt,
): RowMove | undefined {
  const last = length - 1;
  const to = (row: number): RowMove =>
    length === 0 ? BEEP : { kind: "to", to: Math.max(0, Math.min(last, row)) };
  const down = (by: number) => (at < last ? to(at + by) : BEEP);
  const up = (by: number) => (at > 0 ? to(at - by) : BEEP);
  const page = Math.max(1, count ?? halfPage);
  const scrolled = (move: RowMove, by: number): RowMove =>
    move.kind === "to" ? { ...move, by } : move;
  switch (keys.join("")) {
    case "j":
    case "<Down>":
      return down(count ?? 1);
    case "k":
    case "<Up>":
      return up(count ?? 1);
    case "gg":
      return to((count ?? 1) - 1);
    case "G":
      return to(count === undefined ? last : count - 1);
    case "<C-d>":
      return scrolled(down(page), page);
    case "<C-u>":
      return scrolled(up(page), -page);
  }
  return undefined;
}

/** A row that may have others under it. */
export interface FoldingRow {
  readonly depth: number;
  /** It opens, onto the rows under it. */
  readonly parent: boolean;
  readonly open: boolean;
  /** It heads the rows after it, which stand at its own depth. */
  readonly heading?: boolean;
}

export type RowStep =
  | RowMove
  /** The cursor's row opened or closed. */
  | { readonly kind: "open" | "close" }
  /** Up to the row it is under. */
  | { readonly kind: "up"; readonly to: number }
  /** Into a row with none under it: `l`, or `<CR>` `o`. */
  | { readonly kind: "into" | "activate" };

const under = (above: FoldingRow, row: FoldingRow): boolean =>
  above.depth < row.depth ||
  (above.heading === true && row.heading !== true && above.depth === row.depth);

/** What `keys` do in rows that open, or `undefined`: they are none of these keys. */
export function rowStep(
  keys: readonly Key[],
  count: number | undefined,
  rows: readonly FoldingRow[],
  at: number,
  halfPage: number,
): RowStep | undefined {
  const move = rowMove(keys, count, { length: rows.length, at, halfPage });
  if (move !== undefined) return move;
  const row = rows[at];
  const toggled = { kind: row?.open === true ? "close" : "open" } as const;
  switch (keys.join("")) {
    case "l":
    case "<Right>": {
      if (row === undefined) return BEEP;
      if (!row.parent) return { kind: "into" };
      if (!row.open) return { kind: "open" };
      const first = rows[at + 1];
      return first !== undefined && under(row, first)
        ? { kind: "to", to: at + 1 }
        : BEEP;
    }
    case "h":
    case "<Left>": {
      if (row === undefined) return BEEP;
      if (row.open) return { kind: "close" };
      let to = at - 1;
      while (to >= 0 && !under(rows[to]!, row)) to -= 1;
      return to < 0 ? BEEP : { kind: "up", to };
    }
    case "za":
      return row?.parent === true ? toggled : BEEP;
    case "<CR>":
    case "o":
      if (row === undefined) return BEEP;
      return row.parent ? toggled : { kind: "activate" };
  }
  return undefined;
}
