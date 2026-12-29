/**
 * A table whose rows are a tree (the Task Manager's processes, the Token
 * Manager's Agents): its folding, its current row and its keys. The window
 * gives the columns, the order of a level and which rows begin open.
 *
 * Its rows are sorted again every few seconds under the person's hand, so the
 * table keeps the focus itself and names the current row
 * (`aria-activedescendant`), and asks the owner of a tree's keys what one does
 * (`accessibility/roleKeys.ts`). Return and Space open and close the current
 * row, as a double click does.
 */

import { toggled } from "../../model/toggled";
import { leavesBy } from "./shell/leavesBy";
import { isChord, pressesControl } from "../../model/keyPress";
import {
  useCallback,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { treeStep, type ShownTreeRow } from "../accessibility/roleKeys";

interface TreeBranch<R> {
  readonly id: string;
  readonly children: readonly R[];
}

/** A row as it is shown. */
export interface ShownRow<R> extends ShownTreeRow {
  readonly row: R;
}

/**
 * The rows shown: every level in the order `sorted` gives it, a branch's
 * children under it while it is open.
 */
export function shownRows<R extends TreeBranch<R>>(
  rows: readonly R[],
  sorted: (level: readonly R[]) => readonly R[],
  isOpen: (row: R, depth: number) => boolean,
  depth = 0,
): ShownRow<R>[] {
  return sorted(rows).flatMap((row) => {
    if (row.children.length === 0) return [{ row, depth, open: undefined }];
    const open = isOpen(row, depth);
    return [
      { row, depth, open },
      ...(open ? shownRows(row.children, sorted, isOpen, depth + 1) : []),
    ];
  });
}

/** The rows the person opened or closed: each is the other way than it began. */
export function useToggled(): [ReadonlySet<string>, (id: string) => void] {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback((id: string) => {
    setIds((current) => toggled(current, id));
  }, []);
  return [ids, toggle];
}

/** What a window draws in a row. */
export interface RowFace {
  /** Its name's cell, after the fold's mark. */
  readonly name: ReactNode;
  /** The name's tooltip. */
  readonly title?: string | undefined;
  /** The cells after the name's. */
  readonly cells: ReactNode;
  /** What the window's own styles tell its rows apart by. */
  readonly marks: Readonly<Record<`data-${string}`, string | undefined>>;
}

const rowId = (id: string) => `tm-row-${id}`;

export function TreeTable<R extends TreeBranch<R>>({
  rows,
  columns,
  empty,
  draw,
  onToggle,
  onClose,
  className = "",
  ...table
}: {
  readonly rows: readonly ShownRow<R>[];
  /** The row of headings. */
  readonly columns: ReactNode;
  /** Said where there are no rows. */
  readonly empty?: ReactNode;
  readonly draw: (row: R) => RowFace;
  readonly onToggle: (id: string) => void;
  /** Escape: the window closes. */
  readonly onClose: () => void;
  /** Which of the window's sets of columns, for its styles. */
  readonly "data-view"?: string;
} & Pick<HTMLAttributes<HTMLDivElement>, "className" | "aria-label">) {
  const [selected, setSelected] = useState<string>();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isChord(event)) return;
    if (leavesBy(event)) {
      onClose();
      return;
    }
    const at = rows.findIndex((one) => one.row.id === selected);
    // A button in a row, or a heading, is pressed by its own Return and Space.
    const turns =
      pressesControl(event.key) &&
      event.target === event.currentTarget &&
      rows[at]?.open !== undefined;
    const to = turns ? "toggle" : treeStep(event, at, rows);
    if (to === undefined) return;
    event.preventDefault();
    if (to === "toggle") {
      // Held down, Return and Space turn it once, as a button's do.
      if (!(turns && event.repeat)) onToggle(rows[at]!.row.id);
      return;
    }
    const { id } = rows[to]!.row;
    setSelected(id);
    document.getElementById(rowId(id))?.scrollIntoView({ block: "nearest" });
  };
  return (
    <div
      {...table}
      className={`tm-table ${className}`.trim()}
      role="treegrid"
      aria-activedescendant={
        selected === undefined ? undefined : rowId(selected)
      }
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      {columns}
      {rows.length === 0 ? empty : null}
      {rows.map(({ row, depth, open }) => {
        const face = draw(row);
        return (
          <div
            key={row.id}
            role="row"
            id={rowId(row.id)}
            className="mac-hit tm-row"
            {...face.marks}
            data-depth={depth}
            aria-level={depth + 1}
            aria-expanded={open}
            aria-selected={row.id === selected}
            onClick={() => {
              setSelected(row.id);
            }}
            onDoubleClick={() => {
              if (open !== undefined) onToggle(row.id);
            }}
          >
            <div role="gridcell" className="tm-name" title={face.title}>
              {Array.from({ length: depth }, (_, level) => (
                <span key={level} className="tm-guide" aria-hidden="true" />
              ))}
              <button
                type="button"
                tabIndex={-1}
                className="mac-twisty"
                aria-hidden="true"
                data-open={open === true ? "" : undefined}
                data-leaf={open === undefined ? "" : undefined}
                disabled={open === undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggle(row.id);
                }}
              />
              {face.name}
            </div>
            {face.cells}
          </div>
        );
      })}
    </div>
  );
}

/** A column's header, which sorts the levels by it when pressed. */
export function SortHeader({
  label,
  title,
  sorted,
  onSort,
  ...cell
}: {
  readonly label: string;
  readonly title?: string;
  readonly sorted: "ascending" | "descending" | undefined;
  readonly onSort: () => void;
  readonly className: string;
  readonly "data-column"?: string;
}) {
  return (
    <div {...cell} role="columnheader" aria-sort={sorted ?? "none"}>
      <button
        type="button"
        className="mac-hit tm-sort"
        title={title}
        onClick={onSort}
      >
        {label}
      </button>
    </div>
  );
}
