/**
 * `FakeView`: the `WindowView` of vitest (`docs/editor.md` "The view:
 * Monaco", "Tests"). Monospace: one x unit per screen cell, a tab to the
 * buffer's tab size, East Asian wide characters and emoji two cells. Lines
 * wrap at a fixed width (`wrap` cells; none by default), so the display
 * motions (`gj gk g0 g$ gm`, `H M L`, the scroll keys) are unit-testable.
 * Folding is Monaco's indentation rule (`folding`): a line the next
 * non-blank line is indented past starts a region that ends before the next
 * line indented no deeper (blank lines in between belong to it, and the line
 * that closes a block, `}`, does not; with `offSide`, the blank lines at its
 * end do not either). A collapsed region's lines after its
 * first are not view lines.
 *
 * Its insert primitives do what Monaco's commands do at every cursor, as far
 * as the engine's tests need: `type` inserts, `newline` keeps the indent of
 * the line before the cursor, written anew in steps of the indent size
 * (Monaco's auto-indent, at its simplest),
 * `deleteLeft` / `deleteRight` remove a grapheme or join lines
 * (`deleteLeft` in the indent goes to the stop before), `tab` indents to the
 * next indent stop, `outdent` to the one before. `view.suite.ts` runs the same
 * cases on this view and on Monaco's. Unlike
 * Monaco, typing makes no undo stops of its own: an insert is one undo group
 * here, while in the app Monaco's typing stops split it (`docs/editor.md`
 * "Undo"), so a test must not count on one or the other.
 *
 * Everything the engine told it is kept for tests to read: `shown`,
 * `highlights`, `inputEditable`, `top`.
 */

import { clamp } from "../../model/clamp";
import { graphemes } from "../../model/graphemes";
import { rangeInLine } from "../../model/rangeInLine";
import type { TextBuffer } from "./buffer";
import { mapPos, normalise } from "./cursors";
import { indentOfCells } from "./textFormat";
import {
  type CursorPlaces,
  type CursorSet,
  type Mode,
  type Pos,
  type Range,
  type TextEdit,
  placesOf,
  order,
  range,
} from "./types";
import {
  cellWidth,
  indentOf,
  previousGrapheme,
  nextGrapheme,
  cellsAt,
} from "./text";
import {
  type ScrollPlace,
  cursorRows,
  type FoldRegion,
  type Folding,
  type HighlightKind,
  type InsertPrimitives,
  PLACE_LINES,
  type Reveal,
  type RowPos,
  type WindowView,
} from "./view";

export interface FakeViewOptions {
  /** Cells per screen row; a longer line wraps. Default: no wrapping. */
  readonly wrap?: number;
  /** Rows on screen. Default 20. */
  readonly height?: number;
  /** The text area's width in cells, when it does not wrap. Default 80 (`wrap` when it wraps). */
  readonly width?: number;
  /** The language's blocks end by indentation (a plain text's too): a fold's last blank lines are not its. */
  readonly offSide?: boolean;
}

interface Row {
  /** 0-based UTF-16 offsets of the row's text in its line: [start, end). */
  readonly start: number;
  readonly end: number;
  /** Each grapheme on the row: where it starts and its x (cells from the row's start). */
  readonly cells: readonly {
    readonly index: number;
    readonly x: number;
    readonly width: number;
  }[];
}

export class FakeView implements WindowView {
  readonly wrap: number;
  readonly height: number;
  readonly width: number;
  /** The first visible view line. */
  top = 1;
  /** What `showCursors` was last given. */
  shown: { set: CursorSet; mode: Mode } | undefined;
  readonly highlights = new Map<HighlightKind, readonly Range[]>();
  inputEditable = false;
  /** The start lines of the collapsed folds. */
  private readonly offSide: boolean;
  private readonly collapsed = new Set<number>();
  /** Monaco's cursors, as the insert primitives see and move them. */
  private places: CursorPlaces | undefined;

  constructor(
    private readonly buffer: TextBuffer,
    options: FakeViewOptions = {},
  ) {
    this.wrap = options.wrap ?? Number.POSITIVE_INFINITY;
    this.height = options.height ?? 20;
    this.offSide = options.offSide ?? false;
    this.width =
      options.width ??
      (Number.isFinite(this.wrap) ? this.wrap : undefined) ??
      80;
  }

  // ---- geometry -------------------------------------------------------------

  private rows(lineNumber: number): Row[] {
    const text = this.buffer.getLineContent(lineNumber);
    const tabSize = this.buffer.getOptions().tabSize;
    const rows: Row[] = [];
    let cells: { index: number; x: number; width: number }[] = [];
    let start = 0;
    let vcol = 0;
    let rowStartVcol = 0;
    for (const g of graphemes(text)) {
      const width = cellsAt(g.text, vcol, tabSize);
      if (cells.length > 0 && vcol - rowStartVcol + width > this.wrap) {
        rows.push({ start, end: g.index, cells });
        cells = [];
        start = g.index;
        rowStartVcol = vcol;
      }
      cells.push({ index: g.index, x: vcol - rowStartVcol, width });
      vcol += width;
    }
    rows.push({ start, end: text.length, cells });
    return rows;
  }

  /** Each hidden line's fold: the first line of the outermost collapsed region over it. */
  private hiddenLines(): Map<number, number> {
    const hidden = new Map<number, number>();
    for (const r of this.folding.regions()) {
      if (!r.collapsed || hidden.has(r.start)) continue;
      for (let l = r.start + 1; l <= r.end; l++) {
        if (!hidden.has(l)) hidden.set(l, r.start);
      }
    }
    return hidden;
  }

  /** The first view line of each model line, and the row count. */
  private firstViewLine(lineNumber: number): number {
    const hidden = this.hiddenLines();
    const line = hidden.get(lineNumber) ?? lineNumber;
    let v = 1;
    for (let l = 1; l < line; l++) {
      if (!hidden.has(l)) v += this.rows(l).length;
    }
    return v;
  }

  private rowAt(viewLine: number): {
    lineNumber: number;
    row: Row;
    last: boolean;
  } {
    if (
      !Number.isInteger(viewLine) ||
      viewLine < 1 ||
      viewLine > this.viewLineCount()
    ) {
      throw new Error(
        `FakeView: view line ${String(viewLine)} is not in 1..${String(this.viewLineCount())}`,
      );
    }
    let v = 1;
    const hidden = this.hiddenLines();
    for (let l = 1; l <= this.buffer.getLineCount(); l++) {
      if (hidden.has(l)) continue;
      const rows = this.rows(l);
      if (viewLine < v + rows.length) {
        const i = viewLine - v;
        return { lineNumber: l, row: rows[i], last: i === rows.length - 1 };
      }
      v += rows.length;
    }
    throw new Error("FakeView: unreachable");
  }

  private rowIndexOf(p: Pos): number {
    const rows = this.rows(p.lineNumber);
    const index = p.column - 1;
    const i = rows.findIndex((r) => index >= r.start && index < r.end);
    return i < 0 ? rows.length - 1 : i;
  }

  modelToView(p: Pos): RowPos {
    const fold = this.hiddenLines().get(p.lineNumber);
    if (fold !== undefined) {
      return { viewLine: this.firstViewLine(fold), column: 1 };
    }
    const rows = this.rows(p.lineNumber);
    const i = this.rowIndexOf(p);
    return {
      viewLine: this.firstViewLine(p.lineNumber) + i,
      column: p.column - rows[i].start,
    };
  }

  viewToModel(p: RowPos): Pos {
    const { lineNumber, row } = this.rowAt(p.viewLine);
    const index = Math.min(row.start + p.column - 1, row.end);
    return { lineNumber, column: index + 1 };
  }

  viewLineCount(): number {
    let n = 0;
    const hidden = this.hiddenLines();
    for (let l = 1; l <= this.buffer.getLineCount(); l++) {
      if (!hidden.has(l)) n += this.rows(l).length;
    }
    return n;
  }

  viewLineRange(viewLine: number): Range {
    const { lineNumber, row } = this.rowAt(viewLine);
    return rangeInLine(lineNumber, row.start + 1, row.end + 1);
  }

  windowRows(): number {
    return this.height;
  }

  textAreaWidth(): number {
    return this.width;
  }

  cellWidth(): number {
    return 1;
  }

  visibleViewLines(): { first: number; last: number } {
    return {
      first: this.top,
      last: Math.min(this.top + this.height - 1, this.viewLineCount()),
    };
  }

  xOf(p: Pos): number {
    const rows = this.rows(p.lineNumber);
    const row = rows[this.rowIndexOf(p)];
    const index = p.column - 1;
    const cell = row.cells.find((c) => c.index >= index);
    if (cell) return cell.x;
    const last = row.cells.at(-1);
    return last ? last.x + last.width : 0;
  }

  positionAtX(viewLine: number, x: number): Pos {
    const { lineNumber, row, last } = this.rowAt(viewLine);
    const cell = row.cells.find((c) => x < c.x + c.width);
    if (cell) return { lineNumber, column: cell.index + 1 };
    if (last || row.cells.length === 0) {
      return { lineNumber, column: row.end + 1 };
    }
    return { lineNumber, column: (row.cells.at(-1)?.index ?? 0) + 1 };
  }

  // ---- folding ---------------------------------------------------------------

  readonly folding: Folding = {
    regions: () => this.indentRegions(),
    setCollapsed: (startLines, collapsed) => {
      const starts = new Set(this.indentRegions().map((r) => r.start));
      for (const line of startLines) {
        if (!starts.has(line)) {
          throw new Error(`FakeView: no fold starts on line ${String(line)}`);
        }
        if (collapsed) this.collapsed.add(line);
        else this.collapsed.delete(line);
      }
    },
  };

  /** Monaco's indentation rule (`indentRangeProvider.js`, no 'offSide'), top to bottom. */
  private indentRegions(): FoldRegion[] {
    const { tabSize } = this.buffer.getOptions();
    const count = this.buffer.getLineCount();
    const indents: number[] = [];
    for (let l = 1; l <= count; l++) {
      indents[l] = indentLevel(this.buffer.getLineContent(l), tabSize);
    }
    const regions: FoldRegion[] = [];
    for (let l = 1; l <= count; l++) {
      const indent = indents[l];
      if (indent < 0) continue;
      let next = l + 1;
      while (next <= count && indents[next] < 0) next++;
      if (next > count || indents[next] <= indent) continue;
      let end = next;
      while (
        end + 1 <= count &&
        (indents[end + 1] < 0 || indents[end + 1] > indent)
      ) {
        end++;
      }
      // The region stops before the next line indented no deeper; blank
      // lines after the block's last line belong to it.
      while (this.offSide && indents[end] < 0) end--;
      if (end - l < 1) continue;
      regions.push({
        start: l,
        end,
        collapsed: this.collapsed.has(l),
      });
    }
    return regions;
  }

  // ---- what the engine tells it --------------------------------------------

  showCursors(set: CursorSet, mode: Mode): void {
    this.shown = { set, mode };
    this.places = set;
  }

  setHighlights(kind: HighlightKind, ranges: readonly Range[]): void {
    this.highlights.set(kind, ranges);
  }

  scrollToViewLine(viewLine: number, at: ScrollPlace): void {
    const top =
      at === "top"
        ? viewLine
        : at === "bottom"
          ? viewLine - this.height + 1
          : viewLine - Math.floor(this.height / 2);
    this.setTop(top);
  }

  scrollByViewLines(n: number): void {
    this.setTop(this.top + n);
  }

  reveal(pos: Pos, how: Reveal): void {
    const v = this.modelToView(pos).viewLine;
    if (how === "place") {
      const { from, to } = cursorRows(
        this.visibleViewLines(),
        this.viewLineCount(),
        PLACE_LINES,
      );
      if (v < from || v > to) this.scrollToViewLine(v, "center");
      return;
    }
    const { first, last } = this.visibleViewLines();
    if (v >= first && v <= first + this.height - 1 && v <= last) return;
    if (how === "centerIfOutside") this.scrollToViewLine(v, "center");
    else this.scrollToViewLine(v, v < first ? "top" : "bottom");
  }

  private setTop(top: number): void {
    this.top = clamp(top, 1, this.viewLineCount());
  }

  setInputEditable(editable: boolean): void {
    this.inputEditable = editable;
  }

  // ---- the insert primitives --------------------------------------------------

  get insertFed(): InsertPrimitives {
    return this.insert;
  }

  readonly insert: InsertPrimitives = {
    type: (text) => {
      if (/[\r\n]/u.test(text)) {
        throw new Error("FakeView.insert.type: a line break is newline()'s");
      }
      this.editAtCursors((place) => ({ range: selection(place), text }));
    },
    newline: () => {
      this.editAtCursors((place) => {
        const line = this.buffer.getLineContent(place.head.lineNumber);
        const { tabSize, insertSpaces } = this.buffer.getOptions();
        const width = widthOf(
          indentOf(line).slice(0, place.head.column - 1),
          tabSize,
        );
        const indent = indentOfCells(width, tabSize, insertSpaces);
        const { lineNumber, column } = place.head;
        const blanks = indentOf(line.slice(column - 1)).length;
        // Up to the next cursor, whose own line break comes there.
        const to = Math.min(
          column + blanks,
          ...this.current()
            .cursors.map((c) => c.head)
            .filter((h) => h.lineNumber === lineNumber && h.column > column)
            .map((h) => h.column),
        );
        return [
          { range: selection(place), text: "\n" + indent },
          { range: rangeInLine(lineNumber, column, to), text: "" },
        ];
      });
    },
    deleteLeft: () => {
      this.editAtCursors(({ head }) => {
        if (head.column > 1) {
          const line = this.buffer.getLineContent(head.lineNumber);
          const from = this.inIndent(head)
            ? indexAt(
                line,
                stopBefore(
                  widthOf(line.slice(0, head.column - 1), this.tabSize()),
                  this.buffer.getOptions().indentSize,
                ),
                this.tabSize(),
              )
            : previousGrapheme(line, head.column - 1);
          return { range: rangeOf(head.lineNumber, from + 1, head), text: "" };
        }
        if (head.lineNumber === 1) return undefined;
        const above = head.lineNumber - 1;
        return {
          range: {
            startLineNumber: above,
            startColumn: this.buffer.getLineMaxColumn(above),
            endLineNumber: head.lineNumber,
            endColumn: 1,
          },
          text: "",
        };
      });
    },
    deleteRight: () => {
      this.editAtCursors(({ head }) => {
        const line = this.buffer.getLineContent(head.lineNumber);
        if (head.column - 1 < line.length) {
          const to = nextGrapheme(line, head.column - 1);
          return {
            range: rangeInLine(head.lineNumber, head.column, to + 1),
            text: "",
          };
        }
        if (head.lineNumber === this.buffer.getLineCount()) return undefined;
        return {
          range: {
            startLineNumber: head.lineNumber,
            startColumn: head.column,
            endLineNumber: head.lineNumber + 1,
            endColumn: 1,
          },
          text: "",
        };
      });
    },
    tab: () => {
      const { indentSize, insertSpaces } = this.buffer.getOptions();
      this.editAtCursors((place) => {
        const vcol = this.xOf(place.head) + this.rowStartX(place.head);
        const text = insertSpaces
          ? " ".repeat(indentSize - (vcol % indentSize))
          : "\t";
        return { range: selection(place), text };
      });
    },
    outdent: () => {
      const { indentSize, tabSize, insertSpaces } = this.buffer.getOptions();
      const lines = new Set(
        this.current().cursors.map((c) => c.head.lineNumber),
      );
      const edits: TextEdit[] = [];
      for (const lineNumber of lines) {
        const indent = indentOf(this.buffer.getLineContent(lineNumber));
        if (indent === "") continue;
        const width = widthOf(indent, tabSize);
        edits.push({
          range: rangeOf(lineNumber, 1, {
            lineNumber,
            column: indent.length + 1,
          }),
          text: insertSpaces
            ? " ".repeat(stopBefore(width, indentSize))
            : "\t".repeat(stopBefore(width, tabSize) / tabSize),
        });
      }
      this.apply(edits);
    },
    cursors: () => this.current(),
  };

  /** The x of a row's start within its line (wrapped rows start further right). */
  private rowStartX(p: Pos): number {
    const tabSize = this.buffer.getOptions().tabSize;
    const rows = this.rows(p.lineNumber);
    const row = rows[this.rowIndexOf(p)];
    const text = this.buffer.getLineContent(p.lineNumber);
    let v = 0;
    for (const g of graphemes(text)) {
      if (g.index >= row.start) break;
      v = g.text === "\t" ? v + tabSize - (v % tabSize) : v + cellWidth(g.text);
    }
    return v;
  }

  private tabSize(): number {
    return this.buffer.getOptions().tabSize;
  }

  /** Only the line's indent is before `head`, and some of it is. */
  private inIndent(head: Pos): boolean {
    const line = this.buffer.getLineContent(head.lineNumber);
    return head.column > 1 && head.column - 1 <= indentOf(line).length;
  }

  private current(): CursorPlaces {
    if (!this.places) {
      throw new Error("FakeView: an insert primitive before any showCursors");
    }
    return this.places;
  }

  private editAtCursors(
    edit: (
      place: CursorPlaces["cursors"][number],
    ) => TextEdit | readonly TextEdit[] | undefined,
  ): void {
    this.apply(this.current().cursors.flatMap((place) => edit(place) ?? []));
  }

  private apply(edits: readonly TextEdit[]): void {
    const before = this.current();
    if (edits.length === 0) return;
    let after: CursorPlaces = before;
    this.buffer.pushEditOperations(before, edits, () => {
      const moved: CursorSet = {
        cursors: before.cursors.map((c) => {
          const head = mapPos(c.head, edits).pos;
          return { head, anchor: head, wantX: 0 };
        }),
        primary: before.primary,
      };
      const set = normalise(moved, "insert");
      after = placesOf(set);
      return after;
    });
    this.places = after;
  }
}

function selection(place: { head: Pos; anchor: Pos }): Range {
  return range(...order(place.anchor, place.head));
}

function rangeOf(lineNumber: number, startColumn: number, end: Pos): Range {
  return {
    startLineNumber: lineNumber,
    startColumn,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

/** Monaco's `computeIndentLevel`: the indent in columns, or -1 for a blank line. */
function indentLevel(line: string, tabSize: number): number {
  let indent = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === " ") indent++;
    else if (c === "\t") indent = indent - (indent % tabSize) + tabSize;
    else return indent;
  }
  return -1;
}

/** The cells an indent takes. */
function widthOf(indent: string, tabSize: number): number {
  let width = 0;
  for (const c of indent) width += c === "\t" ? tabSize - (width % tabSize) : 1;
  return width;
}

/** The last stop, every `size` cells, before cell `width`. */
function stopBefore(width: number, size: number): number {
  return width === 0 ? 0 : width - 1 - ((width - 1) % size);
}

/** The index in `line`'s indent whose cell is the nearest to `width`. */
function indexAt(line: string, width: number, tabSize: number): number {
  for (let i = 0; i < line.length; i++) {
    const after = widthOf(line.slice(0, i + 1), tabSize);
    if (after < width) continue;
    const before = widthOf(line.slice(0, i), tabSize);
    return after - width < width - before ? i + 1 : i;
  }
  return line.length;
}
