import { byName } from "./nameOrder.js";
import type { TableNode } from "../../devhub.js";

type Cell = string | number;

/** Numbers before text, and as numbers; text as names sort. */
function byCell(left: Cell, right: Cell): number {
  if (typeof left === "string" && typeof right === "string")
    return byName(left, right);
  if (typeof left === "number" && typeof right === "number")
    return left - right;
  return typeof left === "number" ? -1 : 1;
}

/**
 * A table's rows in the order its `sort` asks for, whoever sorts them: a
 * row with no cell in the column after the rest in either direction, equal
 * rows as they were given.
 */
export function inTableOrder(
  rows: TableNode["rows"],
  sort: NonNullable<TableNode["sort"]>,
): TableNode["rows"][number][] {
  const sign = sort.direction === "ascending" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = a.cells[sort.column];
    const right = b.cells[sort.column];
    if (left === undefined || right === undefined)
      return Number(left === undefined) - Number(right === undefined);
    return sign * byCell(left, right);
  });
}
