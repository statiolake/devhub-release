/**
 * What the engine asks of a window on screen (`docs/editor.md` "The view:
 * Monaco"). `MonacoView` implements it over Monaco's ViewModel; `FakeView`
 * (`fakeView.testKit.ts`) stands in for it in vitest.
 */

import type { LineSpan } from "./lineSpans";
import type {
  Cursor,
  CursorPlaces,
  CursorSet,
  Mode,
  Pos,
  Range,
} from "./types";

export interface RowPos {
  /** 1-based, counting screen rows after wrapping and folding. */
  readonly viewLine: number;
  /**
   * 1-based, in UTF-16 code units from the start of the row's text
   * (`viewLineRange(viewLine)`'s start column is column 1).
   */
  readonly column: number;
}

export interface ViewLines {
  readonly first: number;
  readonly last: number;
}

/** Display geometry of one window. Lines here are VIEW lines (after wrapping and folding). */
export interface View {
  /** The view position showing a model position (a position in a fold: the fold's row). */
  modelToView(p: Pos): RowPos;
  viewToModel(p: RowPos): Pos;
  viewLineCount(): number;
  /** The model range a view line shows (one screen row of a wrapped line, end exclusive). */
  viewLineRange(viewLine: number): Range;
  /** The fully visible rows. */
  visibleViewLines(): ViewLines;
  /**
   * How many rows the window has, by its height: not fewer near the end of
   * the file, where `visibleViewLines` has fewer (`CTRL-D`'s half window).
   */
  windowRows(): number;
  /** The width of the text area, in the units of `xOf` (`gm`'s half a screen). */
  textAreaWidth(): number;
  /** The width of one screen cell (a space), in the units of `xOf`. */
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

export function rowOf(
  view: Pick<View, "modelToView">,
  cursor: Pick<Cursor, "head">,
): number {
  return view.modelToView(cursor.head).viewLine;
}

/**
 * The rows the cursor keeps to in a window that shows `first`..`last` of
 * `total` rows: `margin` rows (`editor.scroll_off`, at most half the window)
 * from either edge, but up to the file's first and last row where they are on
 * screen. One rule for a scroll that takes the cursor along
 * (`actions/scroll.ts`), for `H` `M` `L` (`motions/display.ts`) and for a
 * reveal that scrolls to the cursor (`WindowView.reveal`): did they differ,
 * the reveal would undo the scroll, or scroll after the jump.
 */
export function cursorRows(
  shown: ViewLines,
  total: number,
  scrollOff: number,
): { readonly from: number; readonly to: number; readonly margin: number } {
  const { first, last } = shown;
  const half = Math.floor((last - first) / 2);
  const margin = Math.max(0, Math.min(scrollOff, half));
  return {
    from: first === 1 ? 1 : first + margin,
    to: last === total ? total : last - margin,
    margin,
  };
}

/** The lines a place opened has on each side to be comfortably in view (`WindowView.reveal`). */
export const PLACE_LINES = 5;

/** One fold: lines (always more than one) the window can show as the first of them alone. */
export interface FoldRegion extends LineSpan {
  readonly collapsed: boolean;
}

/**
 * The window's folds (`docs/editor.md` "Folding"). The regions are the
 * indentation folds of the text as it is now (Monaco's own rule, the same in
 * `FakeView`): one per line that the next non-blank line is indented past,
 * ending before the next line indented no deeper.
 */
export interface Folding {
  /** Every region, by its first line (an outer region before the ones in it), start lines all distinct. */
  regions(): readonly FoldRegion[];
  /** Close or open the regions that start on these lines. The view's rows follow at once. */
  setCollapsed(startLines: readonly number[], collapsed: boolean): void;
}

export type HighlightKind = "search" | "incsearch" | "substitute" | "yank";

/**
 * Monaco's own commands at every Monaco cursor, so auto-indent and multi-cursor
 * typing are Monaco's; the engine reads the cursors back with `cursors()` after
 * each (`docs/editor.md`, "Who owns the cursors depends on the mode").
 */
export interface InsertPrimitives {
  /** Monaco's `type`: `text` at every cursor ("\n" is not for this: use `newline`). */
  type(text: string): void;
  /**
   * A line break at every cursor in the place of the blanks after it (as
   * Neovim's 'autoindent' leaves them out), with Monaco's auto-indent, as wide
   * as the indent it goes on from and written by the buffer's options.
   */
  newline(): void;
  /** Monaco's `deleteLeft` (joins with the line above at column 1). */
  deleteLeft(): void;
  /** Monaco's `deleteRight` (joins with the line below at the line end). */
  deleteRight(): void;
  /** Monaco's `tab`: a tab, or spaces to the next tab stop with `insertSpaces`. */
  tab(): void;
  /** Monaco's `outdent`: one indent level less on every cursor's line. */
  outdent(): void;
  cursors(): CursorPlaces;
}

export type Reveal = "minimal" | "place" | "centerIfOutside";

export type ScrollPlace = "top" | "center" | "bottom";

export interface WindowView extends View {
  showCursors(set: CursorSet, mode: Mode): void;
  setHighlights(kind: HighlightKind, ranges: readonly Range[]): void;
  scrollToViewLine(viewLine: number, at: ScrollPlace): void;
  /** The first row on screen, `n` rows down (negative: up), to the file's last row at most. */
  scrollByViewLines(n: number): void;
  /**
   * Scroll `pos` into view. `"minimal"`: the person's own moves, by as little
   * as it takes. `"place"`: a place opened from outside the text
   * (`docs/editor.md`, "A place opened from outside the text"; `PLACE_LINES`
   * around it). `"centerIfOutside"`: what a search line typed so far finds.
   */
  reveal(pos: Pos, how: Reveal): void;
  readonly insert: InsertPrimitives;
  /** `insert` for keys the person did not type (`EngineCore.insert`): Monaco makes no typing stops of its own in them. */
  readonly insertFed: InsertPrimitives;
  readonly folding: Folding;
  setInputEditable(editable: boolean): void;
}
