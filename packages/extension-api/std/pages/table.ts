import { duplicateRow } from "./rows.js";
import { inTableOrder } from "./tableOrder.js";
import type { TableColumn, TableNode } from "../../devhub.js";

export type TableRow = TableNode["rows"][number];
export type Direction = "ascending" | "descending";

export interface TableModelOptions {
  readonly id: string;
  readonly columns: readonly TableColumn[];
  /** The sort to start with; none keeps the rows as given. */
  readonly sort?: NonNullable<TableNode["sort"]>;
}

/**
 * A `table` node's model: rows, sorted by a sortable column. Numbers sort as
 * numbers and before text, text as names do (case aside, digits by their
 * number), a row with no cell in the column after the rest in either direction;
 * equal rows keep their given order.
 */
export interface TableModel {
  set(rows: readonly TableRow[]): void;
  readonly sort: TableNode["sort"];
  /** Sorts by a column: ascending, and descending when it is the sorted one already. */
  sortBy(column: string): void;
  /** Sorts by a column in a direction. */
  setSort(column: string, direction: Direction): void;
  /** Back to the given order. */
  clearSort(): void;
  render(): TableNode;
}

export function tableModel(options: TableModelOptions): TableModel {
  const columns = new Map<string, TableColumn>();
  for (const column of options.columns) {
    if (columns.has(column.id)) {
      throw new Error(`duplicate column "${column.id}"`);
    }
    columns.set(column.id, column);
  }
  let rows: readonly TableRow[] = [];
  let sort = options.sort;
  const sortable = (id: string): void => {
    const column = columns.get(id);
    if (column === undefined) throw new Error(`no column "${id}"`);
    if (column.sortable !== true) {
      throw new Error(`column "${id}" is not sortable`);
    }
  };
  if (sort !== undefined) sortable(sort.column);

  return {
    set(next) {
      const seen = new Set<string>();
      for (const row of next) {
        if (seen.has(row.id)) throw duplicateRow(row.id);
        seen.add(row.id);
      }
      rows = next;
    },
    get sort() {
      return sort;
    },
    sortBy(column) {
      sortable(column);
      sort =
        sort?.column === column && sort.direction === "ascending"
          ? { column, direction: "descending" }
          : { column, direction: "ascending" };
    },
    setSort(column, direction) {
      sortable(column);
      sort = { column, direction };
    },
    clearSort() {
      sort = undefined;
    },
    render() {
      const sorted = sort === undefined ? [...rows] : inTableOrder(rows, sort);
      return {
        type: "table",
        id: options.id,
        columns: options.columns,
        rows: sorted,
        ...(sort === undefined ? {} : { sort }),
      };
    },
  };
}
