/**
 * A page's `table`: columns and rows in the UI font, the heading row
 * sticky, a sortable column's heading pressed to sort (the person's sort,
 * `tableModel.ts`), the focused row the accent as a list's. The column the sort
 * keys work on is marked in the heading while the table has the keys.
 */

import { useRef } from "react";
import type { TableNode } from "../../../../../../packages/extension-api/devhub";
import { Chevron } from "../icons";
import { focusedRowAt, sortedRows, type TableState } from "./tableModel";
import { toneStyle } from "./tone";
import { useRows } from "./useRows";
import type { NodeViewProps } from "./surface";

export function TableView({
  page,
  region,
  node,
  table,
  focused,
}: NodeViewProps<TableNode> & {
  readonly table: TableState;
}) {
  const rows = sortedRows(node, table);
  const scroller = useRef<HTMLDivElement | null>(null);
  const at = focusedRowAt(rows, table);
  useRows(page, scroller, { at, length: rows.length, keyed: focused });
  return (
    <div ref={scroller} className="devhub-extension-page-tablewrap">
      <table className="devhub-extension-page-table" role="grid">
        <thead>
          <tr>
            {node.columns.map((column, index) => {
              const sort =
                table.sort?.column === column.id
                  ? table.sort.direction
                  : undefined;
              return (
                <th
                  key={column.id}
                  scope="col"
                  data-align={column.align}
                  data-cursor={
                    focused && table.column === index ? "" : undefined
                  }
                  data-sortable={column.sortable === true ? "" : undefined}
                  aria-sort={sort}
                  onClick={() => {
                    page.sortTable(region, index);
                  }}
                >
                  <span>{column.label}</span>
                  {sort === undefined ? null : (
                    <span className="devhub-extension-page-sort">
                      <Chevron open={sort === "descending"} />
                    </span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={row.id}
              className="mac-hit"
              data-index={index}
              style={toneStyle(row.tone)}
              aria-selected={row.id === table.focus}
              data-current={focused && row.id === table.focus ? "" : undefined}
              onClick={() => {
                page.clickTableRow(region, row.id);
              }}
              onDoubleClick={() => {
                page.activate(region, row.id);
              }}
            >
              {node.columns.map((column) => (
                <td key={column.id} data-align={column.align}>
                  {row.cells[column.id] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
