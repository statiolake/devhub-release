/**
 * The keys of rows with a cursor, one table for every list DevHub draws in the
 * Editor: the file tree, and an extension page's list, table and form. What a
 * row's opening, closing and `<CR>` do is each one's own.
 */

import { clamp } from "../../model/clamp";
import { sameList } from "../../model/sameList";
import { isCountKey, parseKeys } from "../core/keys";
import type { Key } from "../core/types";

export interface KeyRow<Act extends string = string> {
  readonly act: Act;
  /** Each as it is typed (`gg`, `<C-d>`). */
  readonly keys: readonly string[];
  readonly label: string;
}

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

/** `g` begins `gg`. */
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

export interface TypedKeys {
  readonly count: string;
  readonly pending: readonly Key[];
}

/**
 * Undefined where `key` is no digit of a count, or belongs to the longer key
 * begun after it.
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

export function beginsRowKey(typed: readonly Key[]): boolean {
  return typed.length > 0 && begins([...MOVE_KEYS, ...FOLD_KEYS], typed);
}

/** `at` is the cursor's row, -1 when none has it. */
export interface RowsAt {
  readonly length: number;
  readonly at: number;
  readonly halfPage: number;
}

export type RowMove =
  /** `by`: a half page, which the view scrolls by too. */
  | { readonly kind: "to"; readonly to: number; readonly by?: number }
  | { readonly kind: "beep" };

const BEEP = { kind: "beep" } as const;

/**
 * Undefined: the keys move nothing. Past an end the cursor stops at it, and it
 * beeps where there is nowhere to go, as in a buffer.
 */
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

export interface FoldingRow {
  readonly depth: number;
  readonly parent: boolean;
  readonly open: boolean;
  /** It heads the rows after it, which stand at its own depth. */
  readonly heading?: boolean;
}

export type RowStep =
  | RowMove
  | { readonly kind: "open" | "close" }
  | { readonly kind: "up"; readonly to: number }
  | { readonly kind: "into" | "activate" };

const under = (above: FoldingRow, row: FoldingRow): boolean =>
  above.depth < row.depth ||
  (above.heading === true && row.heading !== true && above.depth === row.depth);

/** One that opens is opened or closed, whatever key acts on it. */
export const activated = (row: FoldingRow) =>
  ({
    kind: !row.parent ? "activate" : row.open ? "close" : "open",
  }) as const;

/** Undefined: they are none of these keys. */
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
      return row?.parent === true ? activated(row) : BEEP;
    case "activate":
      if (row === undefined) return BEEP;
      return activated(row);
  }
  return undefined;
}

/**
 * By id. Where the row is gone, the one now in its place has the focus, else
 * the first.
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
