/**
 * What the engine asks of a window on screen (`docs/editor.md` "The view:
 * Monaco"). Frozen by F5.
 *
 * The engine works on model positions only. Wrapping, folding and layout
 * are the view's, and everything that depends on them goes through `View`:
 * `gj gk g0 g^ g$ gm`, `H M L`, the scroll keys, `zt zz zb`, and `j` / `k`
 * with curswant, which is a pixel x (`xOf`, `positionAtX`), so a vertical
 * move does not drift through narrow and wide glyphs.
 *
 * `MonacoView` (F7) implements it over Monaco's ViewModel; `FakeView`
 * (`testing/fakeView.ts`) is monospace with a fixed wrap width for vitest.
 */

import type { CursorPlaces, CursorSet, Mode, Pos, Range } from "./types";

/** A position in view coordinates: a view line (a screen row) and a column on it. */
export interface ViewPos {
  /** 1-based, counting screen rows after wrapping and folding. */
  readonly viewLine: number;
  /**
   * 1-based, in UTF-16 code units from the start of the row's text
   * (`viewLineRange(viewLine)`'s start column is column 1).
   */
  readonly column: number;
}

/** Display geometry of one window. Lines here are VIEW lines (after wrapping and folding). */
export interface View {
  /** The view position showing a model position (a position in a fold: the fold's row). */
  modelToView(p: Pos): ViewPos;
  viewToModel(p: ViewPos): Pos;
  viewLineCount(): number;
  /** The model range a view line shows (one screen row of a wrapped line, end exclusive). */
  viewLineRange(viewLine: number): Range;
  /** The fully visible rows. */
  visibleViewLines(): { readonly first: number; readonly last: number };
  /**
   * How many rows the window has, by its height: not fewer near the end of
   * the file, where `visibleViewLines` has fewer (`CTRL-D`'s half window).
   */
  windowRows(): number;
  /** The width of the text area, in the units of `xOf` (`gm`'s half a screen). */
  textAreaWidth(): number;
  /**
   * The width of one screen cell (a space), in the units of `xOf`. A
   * curswant that is a column rather than a place on a line (`{N}|`, which
   * may be past the line's end) is that many cells: `(N - 1) * cellWidth()`.
   */
  cellWidth(): number;
  /** Horizontal visual x of a position: from the left edge of its row's text, in pixels. */
  xOf(p: Pos): number;
  /**
   * The position on a view line nearest to a visual x: the grapheme that
   * covers `x`, or past the row's last grapheme when `x` is beyond it (the
   * line end on a line's last row, the last grapheme on an earlier row).
   * The engine clamps it by the caret rule.
   */
  positionAtX(viewLine: number, x: number): Pos;
}

/** One fold: a stretch of lines the window can show as its first line alone. */
export interface FoldRegion {
  /** 1-based model line of the fold's first line (the line a closed fold shows). */
  readonly startLine: number;
  /** 1-based model line of its last line, inclusive; always after `startLine`. */
  readonly endLine: number;
  readonly collapsed: boolean;
}

/**
 * The window's folds (`docs/editor.md` "Folding"). The regions are the
 * indentation folds of the text as it is now (Monaco's own rule, the same in
 * `FakeView`): one per line that the next non-blank line is indented past,
 * ending before the next line indented no deeper. Everything Vim does with
 * them (`zo zc za zR zM zj [z`, which fold is "under the cursor") is the
 * core's, from this list.
 */
export interface Folding {
  /** Every region, by `startLine` (an outer region before the ones in it), start lines all distinct. */
  regions(): readonly FoldRegion[];
  /** Close or open the regions that start on these lines. The view's rows follow at once. */
  setCollapsed(startLines: readonly number[], collapsed: boolean): void;
}

export type HighlightKind = "search" | "incsearch" | "substitute" | "yank";

/**
 * Insert-mode primitives: Monaco's own commands at every Monaco cursor, so
 * auto-indent and multi-cursor typing are Monaco's. In insert and replace
 * mode Monaco's cursor controller is the authority over the cursors; the
 * engine reads them back with `cursors()` after each primitive.
 */
export interface InsertPrimitives {
  /** Monaco's `type`: `text` at every cursor ("\n" is not for this: use `newline`). */
  type(text: string): void;
  /** A line break at every cursor, with Monaco's auto-indent. */
  newline(): void;
  /** Monaco's `deleteLeft` (joins with the line above at column 1). */
  deleteLeft(): void;
  /** Monaco's `deleteRight` (joins with the line below at the line end). */
  deleteRight(): void;
  /** Monaco's `tab`: a tab, or spaces to the next tab stop with `insertSpaces`. */
  tab(): void;
  /** Monaco's `outdent`: one indent level less on every cursor's line. */
  outdent(): void;
  /** Where Monaco's cursors are now. */
  cursors(): CursorPlaces;
}

/** A window on screen: its geometry and what the engine tells it to do. */
export interface WindowView extends View {
  /**
   * Draw these cursors. Outside insert and replace mode they are DevHub's
   * block carets (and in visual mode the selections, with the engine's
   * inclusive ends); in insert and replace mode they become Monaco's own
   * cursors, which the insert primitives then move.
   */
  showCursors(set: CursorSet, mode: Mode): void;
  setHighlights(kind: HighlightKind, ranges: readonly Range[]): void;
  scrollToViewLine(viewLine: number, at: "top" | "center" | "bottom"): void;
  /** CTRL-E / CTRL-Y; CTRL-D / CTRL-F move by `visibleViewLines`. */
  scrollByViewLines(n: number): void;
  reveal(pos: Pos, how: "minimal" | "centerIfOutside"): void;
  readonly insert: InsertPrimitives;
  readonly folding: Folding;
  /** The IME switch: the input is editable only in insert and replace mode. */
  setInputEditable(editable: boolean): void;
}
