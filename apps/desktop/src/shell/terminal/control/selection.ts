/**
 * DevHub's own selection in a terminal (`docs/terminal-mode.md`, "The mouse:
 * selection and links") as its page has it: on the screen, beside the
 * geometry every reader shares (`model/terminalSelection.ts`). Pure: the
 * surface's marks (`marks.ts`) hold the selection.
 */

import {
  selectionRange,
  type Cell,
  type Rows,
  before,
  type Selection,
  rowsOfRange,
  type CellSpan,
  cellBelow,
} from "../../../model/terminalSelection";
import type { Grid } from "../../grid/state";

export {
  lineAt,
  selectedText,
  selectionRange,
  wordAt,
  type Cell,
  type Rows,
  type Selection,
  type Unit,
} from "../../../model/terminalSelection";

/**
 * A selection of the engine's rows as the screen's: its rows less the
 * screen's first (`VtFrame.top`). What is beyond the screen stays beyond it,
 * drawn nowhere and copied all the same (`selectionRange`).
 */
export function onScreen(selection: Selection, top: number): Selection {
  return {
    ...selection,
    anchor: cellBelow(selection.anchor, -top),
    head: cellBelow(selection.head, -top),
  };
}

/** The selection as spans of its rows, to draw in the selection colour. */
export function selectionSpans(selection: Selection, rows: Rows): CellSpan[] {
  const range = selectionRange(selection, rows);
  if (range === undefined) return [];
  return [...rowsOfRange(range, rows.width)].filter(
    ({ col0, col1 }) => col1 > col0,
  );
}

export function extendTo(selection: Selection, at: Cell): Selection {
  // The end farther from the click stays, as Ghostty and iTerm extend.
  const { anchor, head: h } = selection;
  const [first, last] = before(h, anchor) ? [h, anchor] : [anchor, h];
  const keep = before(at, first) ? last : before(last, at) ? first : anchor;
  return { ...selection, anchor: keep, head: at };
}

/** The rows of the terminal's grid as `Rows`: row-major cells, and the wrapped rows. */
export function gridRows(
  grid: Pick<Grid, "width" | "height" | "chars">,
  wrapped: ReadonlySet<number> | undefined,
): Rows {
  return {
    width: grid.width,
    height: grid.height,
    cell: (x, y) => grid.chars[y * grid.width + x] ?? " ",
    wrapped: (y) => wrapped?.has(y) ?? false,
  };
}

export interface MouseFacts {
  /** Shift or Option held. */
  readonly forced: boolean;
  /** The program asked for the mouse (SGR reports). */
  readonly reports: boolean;
}

export type MouseRoute = "program" | "devhub";

/** Who takes a left-button gesture (`docs/terminal-mode.md`, "The mouse: selection and links"). */
export function routeMouse(facts: MouseFacts): MouseRoute {
  if (facts.forced) return "devhub";
  return facts.reports ? "program" : "devhub";
}
