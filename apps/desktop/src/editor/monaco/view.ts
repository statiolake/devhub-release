/**
 * `MonacoView`: the engine's `WindowView` over one Monaco editor
 * (`docs/editor.md` "The view: Monaco"). Its look is the stylesheet's
 * (`view.css`), coloured by the theme's custom properties.
 */

import { clamp } from "../../model/clamp";
import {
  isTyping,
  comparePos,
  isVisual,
  primaryFirst,
  rangeEnd,
  rangeStart,
  type CursorSet,
  type Mode,
  type Pos,
  type Range,
} from "../core/types";
import { cellsOf, indentOf, isBlankLine, columnPast } from "../core/text";
import { indentOfCells } from "../core/textFormat";
import { rangeInLine } from "../../model/rangeInLine";
import { endOf, selectionTarget, startOf } from "../core/targets";
import {
  cursorRows,
  type Folding,
  type HighlightKind,
  type InsertPrimitives,
  PLACE_LINES,
  type Reveal,
  type RowPos,
  type ScrollPlace,
  type WindowView,
  type ViewLines,
} from "../core/view";
import {
  placesToSelections,
  selectionOf,
  selectionsToPlaces,
  setAutoIndents,
} from "./buffer";
import { monaco } from "./load";
import { inputEditable } from "./options";
import { InvisibleMarks, type InvisibleMode } from "./invisibles";
import { MonacoFolding } from "./viewFolding";
import "./view.css";
import { ViewGeometry } from "./viewGeometry";

/**
 * On the editor's container while the carets are DevHub's. Never on Monaco's
 * own root (`getDomNode()`): Monaco rewrites that node's `className` whole on a
 * focus, option or theme change.
 */
export const OWN_CARETS = "devhub-own-carets";
/**
 * On the one view that has the keys: the current window while its pane has them
 * (`EditorWindows.syncActive`), of a comparison's two sides the one the keys
 * act on (`ViewKeys`). A class and not a decoration, so the switch needs no new
 * `showCursors`.
 */
export const HAS_KEYS = "devhub-has-keys";

const SMOOTH = monaco.editor.ScrollType.Smooth;
const IMMEDIATE = monaco.editor.ScrollType.Immediate;

export class MonacoView implements WindowView {
  readonly geometry: ViewGeometry;
  readonly folding: Folding;
  private readonly carets: monaco.editor.IEditorDecorationsCollection;
  private readonly highlights = new Map<
    HighlightKind,
    monaco.editor.IEditorDecorationsCollection
  >();

  constructor(private readonly editor: monaco.editor.ICodeEditor) {
    this.geometry = new ViewGeometry(editor);
    this.folding = new MonacoFolding(editor);
    this.carets = editor.createDecorationsCollection();
    this.invisibleMarks = new InvisibleMarks(editor);
  }

  private readonly invisibleMarks: InvisibleMarks;

  setInvisibles(mode: InvisibleMode): void {
    this.invisibleMarks.setMode(mode);
  }

  private get model(): monaco.editor.ITextModel {
    const model = this.editor.getModel();
    if (!model) throw new Error("MonacoView: the editor has no model");
    return model;
  }

  // ---- geometry ----------------------------------------------------------------

  modelToView(p: Pos): RowPos {
    return this.geometry.modelToView(p);
  }
  viewToModel(p: RowPos): Pos {
    return this.geometry.viewToModel(p);
  }
  viewLineCount(): number {
    return this.geometry.viewLineCount();
  }
  viewLineRange(viewLine: number): Range {
    return this.geometry.viewLineRange(viewLine);
  }
  windowRows(): number {
    return this.geometry.windowRows();
  }
  textAreaWidth(): number {
    return this.geometry.textAreaWidth();
  }
  cellWidth(): number {
    return this.geometry.cellWidth();
  }
  visibleViewLines(): ViewLines {
    return this.geometry.visibleViewLines();
  }
  xOf(p: Pos): number {
    return this.geometry.xOf(p);
  }
  positionAtX(viewLine: number, x: number): Pos {
    return this.geometry.positionAtX(viewLine, x);
  }

  // ---- cursors -------------------------------------------------------------------

  showKeys(has: boolean): void {
    this.editor.getContainerDomNode().classList.toggle(HAS_KEYS, has);
  }

  showCursors(set: CursorSet, mode: Mode): void {
    const node = this.editor.getContainerDomNode();
    if (isTyping(mode)) {
      node.classList.remove(OWN_CARETS);
      this.carets.clear();
      this.editor.updateOptions({
        cursorStyle: mode === "replace" ? "underline" : "line",
      });
      this.editor.setSelections(placesToSelections(set));
      return;
    }
    node.classList.add(OWN_CARETS);
    this.editor.setSelections(
      isVisual(mode) ? this.visualSelections(set, mode) : caretsOf(set),
    );
    this.carets.set(set.cursors.map((c) => this.caretDecoration(c.head)));
  }

  /**
   * What an operator would act on (`selectionTarget`): a block is one selection
   * per line.
   */
  private visualSelections(set: CursorSet, mode: Mode): monaco.Selection[] {
    if (!isVisual(mode)) {
      throw new Error(`MonacoView: ${mode} is not a visual mode`);
    }
    const model = this.model;
    const tabSize = model.getOptions().tabSize;
    const lines = {
      getLineCount: () => model.getLineCount(),
      getLineContent: (n: number) => model.getLineContent(n),
    };
    return primaryFirst(set).flatMap((c) => {
      const backward = comparePos(c.head, c.anchor) < 0;
      const target = selectionTarget(lines, c, mode, tabSize);
      if (target.type !== "block") {
        const from = startOf(target);
        const to = endOf(lines, target);
        return [backward ? selectionOf(to, from) : selectionOf(from, to)];
      }
      const rows = backward ? [...target.ranges].reverse() : target.ranges;
      return rows.map((r) => selectionOf(rangeStart(r), rangeEnd(r)));
    });
  }

  private caretDecoration(head: Pos): monaco.editor.IModelDeltaDecoration {
    const text = this.model.getLineContent(head.lineNumber);
    if (head.column - 1 < text.length) {
      return {
        range: new monaco.Range(
          head.lineNumber,
          head.column,
          head.lineNumber,
          columnPast(text, head.column),
        ),
        options: { className: "devhub-caret" },
      };
    }
    return {
      range: new monaco.Range(
        head.lineNumber,
        head.column,
        head.lineNumber,
        head.column,
      ),
      options: {
        className:
          head.column === 1 ? "devhub-caret" : "devhub-caret devhub-caret-eol",
        showIfCollapsed: true,
      },
    };
  }

  setHighlights(kind: HighlightKind, ranges: readonly Range[]): void {
    let collection = this.highlights.get(kind);
    if (!collection) {
      collection = this.editor.createDecorationsCollection();
      this.highlights.set(kind, collection);
    }
    collection.set(
      ranges.map((r) => ({
        range: monaco.Range.lift(r),
        options: { className: `devhub-highlight-${kind}` },
      })),
    );
  }

  // ---- scrolling ---------------------------------------------------------------

  scrollToViewLine(viewLine: number, at: ScrollPlace): void {
    this.editor.setScrollTop(this.geometry.scrollTopFor(viewLine, at), SMOOTH);
  }

  scrollByViewLines(n: number): void {
    const first = this.geometry.visibleViewLines().first;
    const target = clamp(first + n, 1, this.geometry.viewLineCount());
    this.scrollToViewLine(target, "top");
  }

  reveal(pos: Pos, how: Reveal): void {
    if (how === "centerIfOutside") {
      this.editor.revealPositionInCenterIfOutsideViewport(pos, SMOOTH);
      return;
    }
    const row = this.geometry.modelToView(pos).viewLine;
    const total = this.geometry.viewLineCount();
    const scrollOff = this.editor.getOption(
      monaco.editor.EditorOption.cursorSurroundingLines,
    );
    const { from, to, margin } = cursorRows(
      this.geometry.visibleViewLines(),
      total,
      how === "place" ? Math.max(scrollOff, PLACE_LINES) : scrollOff,
    );
    let top: number | undefined;
    if (how === "place") {
      if (row < from || row > to) this.scrollToViewLine(row, "center");
    } else if (row < from) {
      top = this.geometry.scrollTopFor(Math.max(1, row - margin), "top");
    } else if (row > to) {
      top = this.geometry.scrollTopFor(Math.min(total, row + margin), "bottom");
    }
    if (top !== undefined) {
      const lineHeight = this.editor.getOption(
        monaco.editor.EditorOption.lineHeight,
      );
      const near = Math.abs(this.editor.getScrollTop() - top) <= lineHeight;
      this.editor.setScrollTop(top, near ? IMMEDIATE : SMOOTH);
    }
    if (
      !this.editor.getOption(monaco.editor.EditorOption.wrappingInfo)
        .isViewportWrapping
    ) {
      this.revealX(pos);
    }
  }

  private revealX(pos: Pos): void {
    const x = this.geometry.xOf(pos);
    const cell = this.geometry.cellWidth();
    const width = this.geometry.textAreaWidth();
    const left = this.editor.getScrollLeft();
    if (x < left) this.editor.setScrollLeft(x, IMMEDIATE);
    else if (x + cell > left + width)
      this.editor.setScrollLeft(x + cell - width, IMMEDIATE);
  }

  // ---- input ---------------------------------------------------------------------

  setInputEditable(editable: boolean): void {
    this.editor.updateOptions(inputEditable(editable));
  }

  /**
   * The engine replays an insert (`.`, a count) before it makes the input
   * editable.
   */
  private writing(write: () => void): void {
    const readOnly = this.editor.getOption(monaco.editor.EditorOption.readOnly);
    if (readOnly) this.editor.updateOptions({ readOnly: false });
    try {
      write();
    } finally {
      if (readOnly) this.editor.updateOptions({ readOnly: true });
    }
  }

  /**
   * Monaco's cursor controller asks the model for an undo stop between words
   * and kinds of edit, with no option not to.
   */
  private writingWithoutStops(write: () => void): void {
    const model: Partial<monaco.editor.ITextModel> | null =
      this.editor.getModel();
    if (model === null) return;
    // The model's own method again once this one is gone.
    model.pushStackElement = () => undefined;
    try {
      this.writing(write);
    } finally {
      delete model.pushStackElement;
    }
  }

  /**
   * Monaco's Enter, then what `InsertPrimitives.newline` promises and it does
   * not do, in one more edit of the same undo step: the blanks after each
   * cursor go, and each line is as wide as was meant. Monaco reads and writes
   * the indent as if a tab were as wide as an indent (`normalizeIndentation`
   * takes `indentSize` alone), so where the two differ it is given that width,
   * written with tabs of the tab width.
   */
  private enter(): void {
    const model = this.editor.getModel();
    if (model === null) return;
    const { tabSize, indentSize, insertSpaces } = model.getOptions();
    const count = model.getLineCount();
    const broken = (this.editor.getSelections() ?? []).map((s, index) => {
      const at = s.getStartPosition();
      const text = model.getLineContent(at.lineNumber).slice(0, at.column - 1);
      const indent = indentOf(text);
      return {
        index,
        at,
        below: count - s.endLineNumber,
        // What Monaco took the indent to be short of what it is.
        short: cellsOf(indent, tabSize) - cellsOf(indent, indentSize),
      };
    });
    this.editor.trigger("keyboard", "type", { text: "\n" });
    const now = this.editor.getSelections() ?? [];
    const places = [...now];
    const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
    // From the last: the lines made below a cursor are known then.
    let madeBelow = 0;
    broken.sort((a, b) => monaco.Position.compare(b.at, a.at));
    for (const { index, below, short } of broken) {
      const { lineNumber, column } = now[index].getPosition();
      // One more line than the cursor's between brackets, for the closing one.
      const last = model.getLineCount() - below - madeBelow;
      for (let line = lineNumber; line <= last; line++) {
        const blanks = indentOf(model.getLineContent(line));
        const own = line === lineNumber ? blanks.slice(0, column - 1) : blanks;
        const indent =
          tabSize === indentSize
            ? own
            : indentOfCells(
                Math.max(0, cellsOf(own, indentSize) + short),
                tabSize,
                insertSpaces,
              );
        if (indent !== own)
          edits.push({
            range: rangeInLine(line, 1, own.length + 1),
            text: indent,
          });
        if (line !== lineNumber) continue;
        const to = column - own.length + indent.length;
        places[index] = new monaco.Selection(line, to, line, to);
        const after = indentOf(model.getLineContent(line).slice(column - 1));
        if (after !== "")
          edits.push({
            range: rangeInLine(line, column, column + after.length),
            text: "",
          });
      }
      madeBelow += last - lineNumber + 1;
    }
    if (edits.length === 0) return;
    this.geometry.sameTyping(() => {
      this.editor.executeEdits("keyboard", edits, places);
    });
    // The indents alone on their lines, which the next edit takes away when
    // nothing was typed after them: Monaco forgot them at this one.
    const alone = places
      .map((s) => s.positionLineNumber)
      .filter((line) => isBlankLine(model.getLineContent(line)));
    setAutoIndents(model, alone);
  }

  private primitives(wrap: (write: () => void) => void): InsertPrimitives {
    const run = (handlerId: string, payload?: unknown) => {
      wrap(() => {
        this.editor.trigger("keyboard", handlerId, payload);
      });
    };
    return {
      type: (text) => {
        run("type", { text });
      },
      newline: () => {
        wrap(() => {
          this.enter();
        });
      },
      deleteLeft: () => {
        run("deleteLeft");
      },
      deleteRight: () => {
        run("deleteRight");
      },
      tab: () => {
        run("tab");
      },
      outdent: () => {
        run("outdent");
      },
      cursors: () => selectionsToPlaces(this.editor.getSelections() ?? []),
    };
  }

  readonly insert = this.primitives((write) => {
    this.writing(write);
  });

  readonly insertFed = this.primitives((write) => {
    this.writingWithoutStops(write);
  });
}

function caretsOf(set: CursorSet): monaco.Selection[] {
  return placesToSelections({
    cursors: set.cursors.map((c) => ({ head: c.head, anchor: c.head })),
    primary: set.primary,
  });
}
