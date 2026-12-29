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

import { clamp } from "../../model/clamp";
import { sameList } from "../../model/sameList";
import { isCountKey, parseKeys } from "../core/keys";
import type { Key } from "../core/types";

/** The keys that do one thing, and what the help calls it. */
export interface KeyRow<Act extends string = string> {
  readonly act: Act;
  /** Each as it is typed (`gg`, `<C-d>`). */
  readonly keys: readonly string[];
  readonly label: string;
}

/** What `typed` does by `rows`, or `undefined`: it is none of their keys. */
export function actOf<Act extends string>(
  rows: readonly KeyRow<Act>[],
  typed: readonly Key[],
): Act | undefined {
  return rows.find((row) =>
    row.keys.some((keys) => {
      return sameList(parseKeys(keys), typed);
    }),
  )?.act;
}

/** Whether what is typed so far begins a longer key of `rows` (`gg`). */
export function begins(rows: readonly KeyRow[], typed: readonly Key[]) {
  return rows.some((row) =>
    row.keys.some((keys) => {
      const whole = parseKeys(keys);
      return (
        whole.length > typed.length &&
        sameList(whole.slice(0, typed.length), typed)
      );
    }),
  );
}

/** Rows of one label are one line of the help (`helpOf`). */
const MOVE = "移動";
const OPEN_OR_RUN = "行を開閉・実行";

export const MOVE_KEYS = [
  { act: "down", keys: ["j", "<Down>"], label: MOVE },
  { act: "up", keys: ["k", "<Up>"], label: MOVE },
  { act: "first", keys: ["gg"], label: MOVE },
  { act: "last", keys: ["G"], label: MOVE },
  { act: "halfDown", keys: ["<C-d>"], label: MOVE },
  { act: "halfUp", keys: ["<C-u>"], label: MOVE },
] as const satisfies readonly KeyRow[];

export const FOLD_KEYS = [
  { act: "activate", keys: ["<CR>", "o"], label: OPEN_OR_RUN },
  { act: "toggle", keys: ["za"], label: OPEN_OR_RUN },
  { act: "open", keys: ["l", "<Right>"], label: OPEN_OR_RUN },
  { act: "close", keys: ["h", "<Left>"], label: OPEN_OR_RUN },
] as const satisfies readonly KeyRow[];

/** What was typed toward a longer key: a count, and the keys after it. */
export interface TypedKeys {
  readonly count: string;
  readonly pending: readonly Key[];
}

/**
 * What `key` makes of the count typed so far, or `undefined`: it is no digit
 * of one, or belongs to the longer key begun after it.
 */
export function countTyped(
  { count, pending }: TypedKeys,
  key: Key,
): string | undefined {
  return pending.length === 0 && isCountKey(key, count !== "")
    ? count + key
    : undefined;
}

export function countOf(count: string): number | undefined {
  return count === "" ? undefined : Number.parseInt(count, 10);
}

/** Whether what is typed so far begins a longer one of these keys (`gg`, `za`). */
export function beginsRowKey(typed: readonly Key[]): boolean {
  return typed.length > 0 && begins([...MOVE_KEYS, ...FOLD_KEYS], typed);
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
    length === 0 ? BEEP : { kind: "to", to: clamp(row, 0, last) };
  const down = (by: number) => (at < last ? to(at + by) : BEEP);
  const up = (by: number) => (at > 0 ? to(at - by) : BEEP);
  const page = count ?? halfPage;
  const scrolled = (move: RowMove, by: number): RowMove =>
    move.kind === "to" ? { ...move, by } : move;
  switch (actOf<(typeof MOVE_KEYS)[number]["act"]>(MOVE_KEYS, keys)) {
    case "down":
      return down(count ?? 1);
    case "up":
      return up(count ?? 1);
    case "first":
      return to((count ?? 1) - 1);
    case "last":
      return to(count === undefined ? last : count - 1);
    case "halfDown":
      return scrolled(down(page), page);
    case "halfUp":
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
  switch (actOf<(typeof FOLD_KEYS)[number]["act"]>(FOLD_KEYS, keys)) {
    case "open": {
      if (row === undefined) return BEEP;
      if (!row.parent) return { kind: "into" };
      if (!row.open) return { kind: "open" };
      const first = rows[at + 1];
      return first !== undefined && under(row, first)
        ? { kind: "to", to: at + 1 }
        : BEEP;
    }
    case "close": {
      if (row === undefined) return BEEP;
      if (row.open) return { kind: "close" };
      let to = at - 1;
      while (to >= 0 && !under(rows[to]!, row)) to -= 1;
      return to < 0 ? BEEP : { kind: "up", to };
    }
    case "toggle":
      return row?.parent === true ? toggled : BEEP;
    case "activate":
      if (row === undefined) return BEEP;
      return row.parent ? toggled : { kind: "activate" };
  }
  return undefined;
}

/**
 * The row focused once the rows changed from `before` to `now`, by id: the
 * same one; where it is gone the one now in its place, else the first.
 */
export function focusKept(
  focus: string | undefined,
  before: readonly string[],
  now: readonly string[],
): string | undefined {
  if (focus !== undefined && now.includes(focus)) return focus;
  const stood = focus === undefined ? -1 : before.indexOf(focus);
  return now[clamp(stood, 0, Math.max(0, now.length - 1))];
}
