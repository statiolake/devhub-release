/**
 * A page's `table` (XT8), pure: the focused row, the column the sort keys
 * work on and the sort. The sort is the person's and local — the table has
 * no action for it: `s` on a sortable column sorts ascending, again
 * descending, again as the part gave the rows; a click on its heading is
 * the same. The part's own `sort` is where the table starts and what it
 * becomes whenever the part changes it. Keys: `j k gg G <C-d> <C-u>` and
 * counts on the rows, `h`/`l` the column, `<CR>`/`o` the `activate` action
 * on the focused row (as a list's); a row's `actions` bind their keys.
 */

import type { TableNode } from "../../../../../../packages/extension-api/devhub";
import type { PageEffect, PageKey } from "./model";

type Sort = NonNullable<TableNode["sort"]>;
type Row = TableNode["rows"][number];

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

export interface TableStep {
  readonly table: TableState;
  readonly effects: readonly PageEffect[];
  readonly beep?: true;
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

function compare(
  a: string | number | undefined,
  b: string | number | undefined,
) {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** The rows in the order shown: sorted by the sort, ties as the part gave them. */
export function sortedRows(node: TableNode, table: TableState): readonly Row[] {
  const sort = table.sort;
  if (sort === undefined) return node.rows;
  const sign = sort.direction === "ascending" ? 1 : -1;
  return node.rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        sign * compare(a.row.cells[sort.column], b.row.cells[sort.column]) ||
        a.index - b.index,
    )
    .map((one) => one.row);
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
    column: Math.min(was.column, Math.max(0, node.columns.length - 1)),
  };
  const shown = sortedRows(node, next);
  if (shown.some((row) => row.id === next.focus)) return next;
  // Gone: the row now where it was, else the first.
  let index = 0;
  if (next.focus !== undefined && previous !== undefined) {
    const was = sortedRows(previous, before ?? next).findIndex(
      (row) => row.id === next.focus,
    );
    if (was >= 0) index = Math.min(was, shown.length - 1);
  }
  return { ...next, focus: shown[Math.max(0, index)]?.id };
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

export function tableKey(
  node: TableNode,
  table: TableState,
  pending: readonly PageKey[],
  count: number | undefined,
  halfPage: number,
): TableStep {
  const rows = sortedRows(node, table);
  const index = rows.findIndex((row) => row.id === table.focus);
  const at = (i: number): TableStep => {
    const target = rows[Math.max(0, Math.min(rows.length - 1, i))];
    return target === undefined || target.id === table.focus
      ? beep(table)
      : done({ ...table, focus: target.id });
  };
  const column = (to: number): TableStep =>
    to < 0 || to >= node.columns.length
      ? beep(table)
      : done({ ...table, column: to });
  const by = count ?? 1;
  if (pending.join("") === "gg") return at((count ?? 1) - 1);
  if (pending.length !== 1) return beep(table);
  switch (pending[0]) {
    case "j":
    case "<Down>":
      return at(index + by);
    case "k":
    case "<Up>":
      return at(index - by);
    case "G":
      return at(count === undefined ? rows.length - 1 : count - 1);
    case "<C-d>":
      return at(index + (count ?? halfPage));
    case "<C-u>":
      return at(index - (count ?? halfPage));
    case "l":
    case "<Right>":
      return column(table.column + 1);
    case "h":
    case "<Left>":
      return column(table.column - 1);
    case "s":
      return sortBy(node, table, table.column);
    case "<CR>":
    case "o": {
      const row = rows[index];
      return row === undefined
        ? beep(table)
        : done(table, [
            {
              type: "action",
              name: "activate",
              item: { node: node.id, row: row.id },
            },
          ]);
    }
  }
  return beep(table);
}
