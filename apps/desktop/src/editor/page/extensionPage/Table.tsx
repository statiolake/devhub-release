/**
 * A page's `table`: columns and rows in the UI font, the heading row
 * sticky, a sortable column's heading pressed to sort (the person's sort,
 * `tableModel.ts`), the focused row the accent as a list's. The column the sort
 * keys work on is marked in the heading while the table has the keys.
 */

import { useEffect, useRef } from "react";
import type { TableNode } from "../../../../../../packages/extension-api/devhub";
import { Chevron } from "../fileTree/icons";
import { sortedRows, type TableState } from "./tableModel";
import { rowsInSight } from "./rowsInSight";
import type { ExtensionPage } from "./surface";

export function TableView({
  page,
  region,
  node,
  table,
  focused,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: TableNode;
  readonly table: TableState;
  /** The page has the keys and this table is the region. */
  readonly focused: boolean;
}) {
  const rows = sortedRows(node, table);
  const body = useRef<HTMLTableSectionElement | null>(null);
  const at = rows.findIndex((row) => row.id === table.focus);
  useEffect(() => {
    if (at < 0) return;
    body.current
      ?.querySelector(`[data-index="${String(at)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [at]);
  useEffect(() => {
    const element = body.current;
    if (element === null || !focused) return;
    const measure = () => {
      page.setHalfPage(rowsInSight(element) / 2);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [page, focused]);
  return (
    <div className="devhub-extension-page-tablewrap">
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
        <tbody ref={body}>
          {rows.map((row, index) => (
            <tr
              key={row.id}
              data-index={index}
              data-tone={row.tone}
              aria-selected={row.id === table.focus}
              onClick={() => {
                page.clickTableRow(region, row.id);
              }}
              onDoubleClick={() => {
                page.act("activate", { node: node.id, row: row.id });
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
