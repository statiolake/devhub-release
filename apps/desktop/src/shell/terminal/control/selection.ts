/**
 * DevHub's own selection in a terminal (`docs/terminal-mode.md`, "The
 * mouse"): a drag, a double-click's word, a triple-click's line, on the
 * cells the page draws, never a DOM selection. Where the mouse goes
 * instead (the program, when it asked for it) is `routeMouse`.
 *
 * Pure: the surface (`ControlTerminalSurface.tsx`) holds the selection, in
 * the engine's rows, and draws its spans on the screen (`terminalView.ts`);
 * the pty host copies its text from every row it keeps
 * (`ipc/terminalSelection.ts`), the history the screen scrolled past too.
 */

import type { CopySpan } from "../../../ipc/terminalControl";
import {
  selectionRange,
  type Cell,
  type Rows,
  type Selection,
} from "../../../ipc/terminalSelection";

export {
  lineAt,
  selectedText,
  selectionRange,
  wordAt,
  type Cell,
  type Rows,
  type Selection,
  type Unit,
} from "../../../ipc/terminalSelection";

const before = (a: Cell, b: Cell) => a.y < b.y || (a.y === b.y && a.x < b.x);

/**
 * A selection of the engine's rows as the screen's: its rows less the
 * screen's first (`VtFrame.top`). What is beyond the screen stays beyond it,
 * drawn nowhere and copied all the same (`selectionRange`).
 */
export function onScreen(selection: Selection, top: number): Selection {
  return {
    ...selection,
    anchor: { x: selection.anchor.x, y: selection.anchor.y - top },
    head: { x: selection.head.x, y: selection.head.y - top },
  };
}

/** The selection as spans of its rows, to draw in the selection colour. */
export function selectionSpans(selection: Selection, rows: Rows): CopySpan[] {
  const range = selectionRange(selection, rows);
  if (range === undefined) return [];
  const { start, end } = range;
  const spans: CopySpan[] = [];
  for (let y = start.y; y <= end.y; y++) {
    const x0 = y === start.y ? start.x : 0;
    const x1 = y === end.y ? end.x : rows.width - 1;
    if (x1 >= x0) spans.push({ y, x0, x1 });
  }
  return spans;
}

/** A shift-click: the selection's far end from the click stays, the click is its new end. */
export function extendTo(selection: Selection, at: Cell): Selection {
  // The anchor that stays is the end farther from the click, as Ghostty
  // and iTerm extend.
  const { anchor, head: h } = selection;
  const [first, last] = before(h, anchor) ? [h, anchor] : [anchor, h];
  const keep = before(at, first) ? last : before(last, at) ? first : anchor;
  return { ...selection, anchor: keep, head: at };
}

/** The rows of the terminal's grid as `Rows`: row-major cells, and the wrapped rows. */
export function gridRows(
  grid: {
    readonly width: number;
    readonly height: number;
    readonly chars: readonly string[];
  },
  wrapped: ReadonlySet<number> | undefined,
): Rows {
  return {
    width: grid.width,
    height: grid.height,
    cell: (x, y) => grid.chars[y * grid.width + x] ?? " ",
    wrapped: (y) => wrapped?.has(y) ?? false,
  };
}

/** The mouse's left-button gestures. */
export type Gesture = "down" | "drag" | "end" | "double" | "triple";

/** What `routeMouse` decides by. */
export interface MouseFacts {
  /** Shift or Option held: DevHub's selection whatever else would take it. */
  readonly forced: boolean;
  /** The program asked for the mouse (SGR reports). */
  readonly reports: boolean;
}

export type MouseRoute = "program" | "devhub";

/**
 * Who takes a left-button gesture: Shift or Option forces DevHub's
 * selection (as in iTerm and Ghostty); a program that asked for the mouse
 * (vim, `less --mouse`, htop) gets it; anything else is DevHub's selection.
 */
export function routeMouse(facts: MouseFacts): MouseRoute {
  if (facts.forced) return "devhub";
  return facts.reports ? "program" : "devhub";
}
