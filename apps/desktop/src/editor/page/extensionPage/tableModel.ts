/**
 * A page's `table`, pure: the focused row, the column the sort keys
 * work on and the sort. The sort is the person's and local — the table has
 * no action for it: `s` on a sortable column sorts ascending, again
 * descending, again as the part gave the rows; a click on its heading is
 * the same. The part's own `sort` is where the table starts and what it
 * becomes whenever the part changes it. Keys: `j k gg G <C-d> <C-u>` and
 * counts on the rows, `h`/`l` the column, `<CR>`/`o` the `activate` action
 * on the focused row (as a list's); a row's `actions` bind their keys.
 */

import type { TableRow } from "../../../../../../packages/extension-api/std/pages/table";
import { inTableOrder } from "../../../../../../packages/extension-api/std/pages/tableOrder";
import { clamp } from "../../../model/clamp";
import { actOf, focusKept, rowMove, type KeyRow } from "../rowKeys";
import type { TableNode } from "../../../../../../packages/extension-api/devhub";
import { activation } from "./activation";
import type { Key } from "../../core/types";
import type { StepOutcome, PageEffect } from "./model";

type Sort = NonNullable<TableNode["sort"]>;

export interface TableState {
  readonly focus: string | undefined;
  /** The column `s` sorts and `h`/`l` move (an index into `columns`). */
  readonly column: number;
  readonly sort: Sort | undefined;
  /** The part's `sort` as last rendered, written out: a change of it is the part's word. */
  readonly partSort: string;
}

export const EMPTY_TABLE: TableState = {
  focus: undefined,
  column: 0,
  sort: undefined,
  partSort: "",
};

/** Where the row that has the table's focus is among its `rows` in the order shown; -1: none of them. */
export const focusedRowAt = (
  rows: readonly TableRow[],
  table: TableState,
): number => rows.findIndex((row) => row.id === table.focus);

export interface TableStep extends StepOutcome {
  readonly table: TableState;
}

const done = (
  table: TableState,
  effects: readonly PageEffect[] = [],
): TableStep => ({ table, effects });
const beep = (table: TableState): TableStep => ({
  table,
  effects: [],
  beep: true,
});

/** The rows in the order shown: sorted by the sort, ties as the part gave them. */
export function sortedRows(
  node: TableNode,
  table: TableState,
): readonly TableRow[] {
  const sort = table.sort;
  return sort === undefined ? node.rows : inTableOrder(node.rows, sort);
}

/** A new tree: the person's sort and focus kept, the part's word on `sort` taken when it changes. */
export function diffTable(
  node: TableNode,
  before: TableState | undefined,
  previous: TableNode | undefined,
): TableState {
  const was = before ?? EMPTY_TABLE;
  const partSort = JSON.stringify(node.sort ?? null);
  const first = before === undefined || partSort !== was.partSort;
  const sort = first ? node.sort : was.sort;
  const next: TableState = {
    ...was,
    partSort,
    sort:
      sort !== undefined && node.columns.some((c) => c.id === sort.column)
        ? sort
        : undefined,
    column: clamp(was.column, 0, Math.max(0, node.columns.length - 1)),
  };
  const shown = sortedRows(node, next);
  const stood =
    previous === undefined ? [] : sortedRows(previous, before ?? next);
  return {
    ...next,
    focus: focusKept(
      next.focus,
      stood.map((row) => row.id),
      shown.map((row) => row.id),
    ),
  };
}

/** Sort by a column: ascending, then descending, then as the part gave the rows. */
export function sortBy(
  node: TableNode,
  table: TableState,
  index: number,
): TableStep {
  const column = node.columns[index];
  if (column === undefined || column.sortable !== true) {
    return beep({ ...table, column: index });
  }
  const sort = table.sort;
  const next: Sort | undefined =
    sort?.column !== column.id
      ? { column: column.id, direction: "ascending" }
      : sort.direction === "ascending"
        ? { column: column.id, direction: "descending" }
        : undefined;
  return done({ ...table, column: index, sort: next });
}

export const TABLE_KEYS = [
  { act: "left", keys: ["h", "<Left>"], label: "列" },
  { act: "right", keys: ["l", "<Right>"], label: "列" },
  { act: "sort", keys: ["s"], label: "列で並べ替え" },
  { act: "activate", keys: ["<CR>", "o"], label: "行を実行" },
] as const satisfies readonly KeyRow[];

export function tableKey(
  node: TableNode,
  table: TableState,
  pending: readonly Key[],
  count: number | undefined,
  halfPage: number,
): TableStep {
  const rows = sortedRows(node, table);
  const index = focusedRowAt(rows, table);
  const column = (to: number): TableStep =>
    to < 0 || to >= node.columns.length
      ? beep(table)
      : done({ ...table, column: to });
  const move = rowMove(pending, count, {
    length: rows.length,
    at: index,
    halfPage,
  });
  if (move !== undefined)
    return move.kind === "beep"
      ? beep(table)
      : done({ ...table, focus: rows[move.to]?.id });
  switch (actOf<(typeof TABLE_KEYS)[number]["act"]>(TABLE_KEYS, pending)) {
    case "right":
      return column(table.column + 1);
    case "left":
      return column(table.column - 1);
    case "sort":
      return sortBy(node, table, table.column);
    case "activate": {
      const row = rows[index];
      return row === undefined
        ? beep(table)
        : done(table, [activation(node.id, row.id)]);
    }
  }
  return beep(table);
}
