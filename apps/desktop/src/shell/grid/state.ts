/**
 * The terminal's cells: what its view (`terminal/control/terminalView.ts`)
 * folds the PTY's frames into, and the painter (`painter.ts`) draws.
 *
 * The state is mutated in place — a grid is a few thousand cells, rewritten
 * a row at a time on every keystroke, and copying it per change is what a
 * GUI cannot afford. What changed is said beside it: the rows rewritten by
 * the grid (`Grid.dirty`, cleared as they are painted), the rest by
 * `GridChanges`.
 */

import type { EngineColors } from "../../ipc/terminalControl";
import type { StrokeKind } from "./strokes";

/** A cell's style: its lines (`StrokeKind`) and the rest. Colours are 24-bit RGB. */
export interface HlAttr
  extends Readonly<Partial<Record<StrokeKind, boolean>>>,
    Partial<DefaultColours> {
  readonly reverse?: boolean;
  readonly italic?: boolean;
  readonly bold?: boolean;
}

/** `width × height` cells, row-major. */
export interface Grid {
  readonly width: number;
  readonly height: number;
  /** The cell's text; `""` for the right half of a double-width character. */
  readonly chars: string[];
  /** The cell's style id (`GridState.hl`); 0 is the default colours. */
  readonly hls: Int32Array;
  /** Rows rewritten since they were last painted. */
  readonly dirty: Set<number>;
}

/** The colours of a cell that names none. */
export interface DefaultColours extends Omit<EngineColors, "palette"> {
  readonly special: number;
}

/** The grid, the styles its cells name, and the default colours. */
export interface GridState {
  /** Absent until the first frame says its size. */
  grid: Grid | undefined;
  readonly hl: Map<number, HlAttr>;
  defaults: DefaultColours;
}

/** A grid and how much of it is on screen, from its first row. */
export interface GridView {
  readonly state: GridState;
  /** The screen's rows. */
  readonly rows: number;
  /**
   * Rows of the grid under the screen that are drawn: shown as the display
   * rests between rows (`scrollGlide.ts`), cut off otherwise.
   */
  readonly below: number;
}

/** What changed since the last paint, besides the rows rewritten. */
export interface GridChanges {
  /** Every row is painted again: the size, the font or the colours. */
  readonly whole: boolean;
  /**
   * Rows the view moved by in its history (down positive): it glides in
   * from where it was (`scrollGlide.ts`).
   */
  readonly scrolled: number;
}

export const NO_CHANGES: GridChanges = { whole: false, scrolled: 0 };

export function initialGridState(defaults: DefaultColours): GridState {
  return { grid: undefined, hl: new Map(), defaults: { ...defaults } };
}
