/**
 * The `View` geometry of one Monaco editor, by its ViewModel's internals, which
 * no other file touches: `docs/editor.md` "The view: Monaco".
 */

import { rangeStart, range } from "../core/types";
import type { Pos, Range } from "../core/types";
import { graphemeStart, nextGrapheme } from "../core/text";
import type { View, RowPos, ScrollPlace, ViewLines } from "../core/view";
import { monaco } from "./load";

const NO_MODEL = "ViewGeometry: the editor has no model";

interface ViewModelInternals {
  readonly coordinatesConverter: {
    convertViewPositionToModelPosition(p: monaco.IPosition): monaco.Position;
    convertModelPositionToViewPosition(p: monaco.IPosition): monaco.Position;
  };
  getLineCount(): number;
  getLineMinColumn(viewLine: number): number;
  getLineMaxColumn(viewLine: number): number;
  getCompletelyVisibleViewRangeAtScrollTop(scrollTop: number): monaco.Range;
  readonly viewLayout: {
    getVerticalOffsetForLineNumber(viewLine: number): number;
    /**
     * Where the running smooth scroll ends (the position now when none runs).
     */
    getFutureViewport(): { readonly top: number; readonly left: number };
  };
  /** The kind of the last edit typed: a stop of the undo is put where the next is of another. */
  getPrevEditOperationType(): number;
  setPrevEditOperationType(type: number): void;
}

interface EditorInternals {
  _getViewModel(): ViewModelInternals | null;
}

const IMMEDIATE = monaco.editor.ScrollType.Immediate;
const SMOOTH = monaco.editor.ScrollType.Smooth;

export class ViewGeometry implements View {
  constructor(private readonly editor: monaco.editor.ICodeEditor) {}

  private get vm(): ViewModelInternals {
    const vm = (this.editor as unknown as EditorInternals)._getViewModel();
    if (!vm) throw new Error(NO_MODEL);
    return vm;
  }

  /** `edit` goes on in the undo step of what was typed just before it. */
  sameTyping(edit: () => void): void {
    const typed = this.vm.getPrevEditOperationType();
    edit();
    this.vm.setPrevEditOperationType(typed);
  }

  private get model(): monaco.editor.ITextModel {
    const model = this.editor.getModel();
    if (!model) throw new Error(NO_MODEL);
    return model;
  }

  private checkViewLine(viewLine: number): void {
    const count = this.vm.getLineCount();
    if (!Number.isInteger(viewLine) || viewLine < 1 || viewLine > count) {
      throw new Error(
        `ViewGeometry: view line ${String(viewLine)} is not in 1..${String(count)}`,
      );
    }
  }

  // ---- lines -----------------------------------------------------------------

  viewLineCount(): number {
    return this.vm.getLineCount();
  }

  viewLineRange(viewLine: number): Range {
    this.checkViewLine(viewLine);
    const vm = this.vm;
    const convert = vm.coordinatesConverter;
    const start = convert.convertViewPositionToModelPosition({
      lineNumber: viewLine,
      column: vm.getLineMinColumn(viewLine),
    });
    const end = convert.convertViewPositionToModelPosition({
      lineNumber: viewLine,
      column: vm.getLineMaxColumn(viewLine),
    });
    return range(start, end);
  }

  private lastRow(viewLine: number): boolean {
    const range = this.viewLineRange(viewLine);
    return range.endColumn === this.model.getLineMaxColumn(range.endLineNumber);
  }

  modelToView(p: Pos): RowPos {
    // At a wrap point the position is the next row's start (Monaco's
    // default affinity), as `FakeView` has it.
    const viewLine =
      this.vm.coordinatesConverter.convertModelPositionToViewPosition(
        this.model.validatePosition(p),
      ).lineNumber;
    const range = this.viewLineRange(viewLine);
    return { viewLine, column: p.column - range.startColumn + 1 };
  }

  viewToModel(p: RowPos): Pos {
    const range = this.viewLineRange(p.viewLine);
    return {
      lineNumber: range.startLineNumber,
      column: Math.min(range.startColumn + p.column - 1, range.endColumn),
    };
  }

  targetScrollTop(): number {
    return this.vm.viewLayout.getFutureViewport().top;
  }

  visibleViewLines(): ViewLines {
    const vm = this.vm;
    const r = vm.getCompletelyVisibleViewRangeAtScrollTop(
      this.targetScrollTop(),
    );
    return { first: r.startLineNumber, last: r.endLineNumber };
  }

  private lineHeight(): number {
    return this.editor.getOption(monaco.editor.EditorOption.lineHeight);
  }

  windowRows(): number {
    const lineHeight = this.lineHeight();
    return Math.max(
      1,
      Math.floor(this.editor.getLayoutInfo().height / lineHeight),
    );
  }

  textAreaWidth(): number {
    return this.editor.getLayoutInfo().contentWidth;
  }

  cellWidth(): number {
    return this.editor.getOption(monaco.editor.EditorOption.fontInfo)
      .typicalHalfwidthCharacterWidth;
  }

  scrollTopFor(viewLine: number, at: ScrollPlace): number {
    this.checkViewLine(viewLine);
    const top = this.vm.viewLayout.getVerticalOffsetForLineNumber(viewLine);
    const lineHeight = this.lineHeight();
    // Whole rows only: a window whose height is not a multiple of the row
    // would otherwise be scrolled to a fraction of one, and its first line
    // drawn half-clipped under the title. The remainder is left blank below.
    const rows = this.windowRows();
    const scroll =
      at === "top"
        ? top
        : at === "center"
          ? top - Math.floor((rows - 1) / 2) * lineHeight
          : top + lineHeight - rows * lineHeight;
    return Math.max(0, scroll);
  }

  // ---- x -----------------------------------------------------------------------

  private offsets(viewLine: number, positions: readonly Pos[]): number[] {
    const measure = () =>
      positions.map((p) =>
        this.editor.getOffsetForColumn(p.lineNumber, p.column),
      );
    let xs = measure();
    if (xs.every((x) => x >= 0)) return xs;
    const scrollTop = this.editor.getScrollTop();
    const scrollLeft = this.editor.getScrollLeft();
    const target = this.vm.viewLayout.getFutureViewport();
    this.editor.setScrollTop(
      this.vm.viewLayout.getVerticalOffsetForLineNumber(viewLine),
      IMMEDIATE,
    );
    try {
      xs = measure();
    } finally {
      this.editor.setScrollTop(scrollTop, IMMEDIATE);
      this.editor.setScrollLeft(scrollLeft, IMMEDIATE);
      // The scroll to measure ended a running animation: on to its target.
      if (target.top !== scrollTop || target.left !== scrollLeft) {
        this.editor.setScrollPosition(
          { scrollTop: target.top, scrollLeft: target.left },
          SMOOTH,
        );
      }
    }
    if (xs.some((x) => x < 0)) {
      throw new Error(
        `ViewGeometry: view line ${String(viewLine)} could not be measured (is the editor laid out?)`,
      );
    }
    return xs;
  }

  xOf(p: Pos): number {
    const { viewLine } = this.modelToView(p);
    const range = this.viewLineRange(viewLine);
    const start = rangeStart(range);
    const [x0, x] = this.offsets(viewLine, [start, p]);
    return x - x0;
  }

  positionAtX(viewLine: number, x: number): Pos {
    const range = this.viewLineRange(viewLine);
    const lineNumber = range.startLineNumber;
    const text = this.model.getLineContent(lineNumber);
    // The graphemes that start on this row, found from its start (not by
    // segmenting the line, which may be megabytes long).
    const starts: number[] = [];
    for (
      let at = graphemeStart(text, range.startColumn - 1);
      at < range.endColumn - 1 && at < text.length;
      at = nextGrapheme(text, at)
    )
      if (at + 1 >= range.startColumn) starts.push(at + 1);
    if (starts.length === 0) return { lineNumber, column: range.startColumn };
    const last = this.lastRow(viewLine);
    const columns = last ? [...starts, range.endColumn] : starts;
    const xs = this.offsets(
      viewLine,
      [range.startColumn, ...columns].map((column) => ({ lineNumber, column })),
    );
    const x0 = xs[0];
    const rel = xs.slice(1).map((v) => v - x0);
    // The grapheme whose span [its x, the next one's x) holds `x`.
    let i = 0;
    while (i + 1 < starts.length && rel[i + 1] <= x) i++;
    if (last && x >= rel[starts.length]) {
      return { lineNumber, column: range.endColumn };
    }
    return { lineNumber, column: starts[i] };
  }
}
