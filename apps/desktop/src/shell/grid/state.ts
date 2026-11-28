/**
 * The cell grids DevHub draws: what the painter (`painter.ts`) takes, and
 * what the terminal (`terminal/control/paneGrids.ts`) folds tmux's panes
 * into — one grid per pane, a popup's, a chooser's preview.
 *
 * The state is mutated in place — a grid is a few thousand cells, rewritten
 * a row at a time on every keystroke, and copying it per change is what a
 * GUI cannot afford. What a caller may rely on is `GridChanges`: which
 * grids' rows are dirty and what moved, read and cleared at each paint.
 */

/** A cell's style. Colours are 24-bit RGB. */
export interface HlAttr {
  readonly foreground?: number;
  readonly background?: number;
  readonly special?: number;
  readonly reverse?: boolean;
  readonly italic?: boolean;
  readonly bold?: boolean;
  readonly strikethrough?: boolean;
  readonly underline?: boolean;
  readonly undercurl?: boolean;
  readonly underdouble?: boolean;
  readonly underdotted?: boolean;
  readonly underdashed?: boolean;
}

/** One grid: `width × height` cells, row-major. */
export interface Grid {
  readonly id: number;
  width: number;
  height: number;
  /** The cell's text; `""` for the right half of a double-width character. */
  chars: string[];
  /** The cell's style id (`GridState.hl`); 0 is the default colours. */
  hls: Int32Array;
  /** Rows rewritten since the last paint. */
  readonly dirty: Set<number>;
}

/** Every grid, the styles their cells name, and the default colours. */
export interface GridState {
  readonly grids: Map<number, Grid>;
  readonly hl: Map<number, HlAttr>;
  defaults: { foreground: number; background: number; special: number };
}

/** What changed since the last paint. */
export interface GridChanges {
  /** Grids whose size, rows or existence changed. */
  readonly grids: Set<number>;
  cursor: boolean;
  layout: boolean;
  /**
   * Rows each grid's view moved by (down positive): a pane's copy mode
   * scrolled, its new view gliding in from where the old one was
   * (`GridPainter.setShiftedGrids`).
   */
  readonly scrolled: Map<number, number>;
}

export function emptyChanges(): GridChanges {
  return {
    grids: new Set(),
    cursor: false,
    layout: false,
    scrolled: new Map(),
  };
}

export function initialGridState(defaults: {
  foreground: number;
  background: number;
  special: number;
}): GridState {
  return { grids: new Map(), hl: new Map(), defaults: { ...defaults } };
}

/** A grid's top-left, in cells of the surface, and how it stacks. */
export interface GridBox {
  readonly grid: number;
  readonly row: number;
  readonly col: number;
  readonly width: number;
  readonly height: number;
  /** Higher is drawn over lower. */
  readonly z: number;
}
