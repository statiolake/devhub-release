/**
 * `MonacoView`: the engine's `WindowView` (`core/view.ts`) over one Monaco
 * editor (`docs/editor.md` "The view: Monaco").
 *
 * - **Geometry** is `viewGeometry.ts`'s, the one file that reads Monaco's
 *   ViewModel.
 * - **Who owns the cursors depends on the mode.** Outside insert and replace
 *   mode the engine is the authority: `showCursors` pushes its set to
 *   Monaco, whose own caret is hidden, and draws every cursor as a block on
 *   its grapheme (a decoration; past a line's end, a block one character
 *   wide). Visual selections are Monaco selections with the engine's
 *   inclusive ends, built by `targets.ts`' `selectionTarget`, so what is
 *   shown is what an operator acts on (a block is one selection per line).
 *   In insert and replace mode the cursors become Monaco's own (a bar, an
 *   underline in replace mode), and the insert primitives move them.
 * - **The insert primitives** are Monaco's own commands at every Monaco
 *   cursor (`type`, `deleteLeft`, `deleteRight`, `tab`, `outdent`; a line
 *   break is `type` of `"\n"`, with Monaco's auto-indent). They run whatever
 *   the input's state: the engine replays an insert (`.`, a count) before it
 *   makes the input editable, so `readOnly` is lifted around each one.
 * - **Folding** is Monaco's indentation folding, driven by `viewFolding.ts`.
 * - **Scrolls animate**, as VS Code's do: every scroll the engine asks for
 *   (`scrollToViewLine`, `scrollByViewLines`, `reveal`) is Monaco's smooth
 *   scroll (`ScrollType.Smooth`, 125 ms, ease-out). Whether it animates is
 *   the editor's `smoothScrolling` (the `scrollanimation` option and the
 *   OS's reduce-motion, `options.ts` `windowOptions`); off, a smooth scroll
 *   is immediate. A scroll asked for while one runs retargets it from where
 *   it is drawn (Monaco's `Scrollable`), so a held `CTRL-D` never queues;
 *   the engine reads the window at the animation's target
 *   (`viewGeometry.ts`), so the next command computes from where the last
 *   one put it. A reveal of one row is immediate (Monaco's rule), and a
 *   jump of more than 2.5 windows animates only its first and last three
 *   quarters of a window, skipping the middle (Monaco's, as in VS Code). The
 *   carets are decorations on the text, so they move with it in every
 *   frame.
 * - **The IME switch** is `options.ts`' `inputEditable`.
 *
 * Whether a caret is the filled block or a hollow one is whether the view
 * has the keys (`showKeys`, a class: the current window while its pane has
 * them, `EditorWindows.syncActive`; of a comparison's two sides the one the
 * keys act on, `ViewKeys`), not a decoration: the decorations stay the same,
 * so the switch needs no new `showCursors`.
 *
 * The look is the stylesheet's (`view.css`): the classes here
 * (`OWN_CARETS`, `devhub-caret`, `devhub-caret-eol`, `devhub-highlight-*`),
 * coloured by the theme's custom properties (`--devhub-editor-caret`,
 * `--devhub-editor-highlight`, …).
 */

import { clamp } from "../../model/clamp";
import { lineEnd } from "../core/buffer";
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
import { cellsOf, indentOf, isBlankLine, nextGrapheme } from "../core/text";
import { indentOfCells } from "../core/textFormat";
import { rangeInLine } from "../../model/rangeInLine";
import { selectionTarget } from "../core/targets";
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
 * The class on the editor's container (the window's host) while the carets
 * are DevHub's. Never on Monaco's own root (`getDomNode()`): Monaco rewrites
 * that node's `className` whole on a focus, option or theme change, which
 * dropped the class and let its line caret show beside the block.
 */
export const OWN_CARETS = "devhub-own-carets";
/** The class beside it on the one view that has the keys: its carets are filled. */
export const HAS_KEYS = "devhub-has-keys";

/** An engine scroll: animated while the editor's `smoothScrolling` is on. */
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

  /** Which invisible characters are marked (`monaco/invisibles.ts`). */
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

  /** Whether this view has the keys: its carets are filled, else hollow. */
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

  /** Monaco's selections for a visual mode: the primary's first. */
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
      if (target.type === "char") {
        const r = target.range;
        return [
          backward
            ? selectionOf(rangeEnd(r), rangeStart(r))
            : selectionOf(rangeStart(r), rangeEnd(r)),
        ];
      }
      if (target.type === "line") {
        const from = { lineNumber: target.lines.start, column: 1 };
        const to = lineEnd(model, target.lines.end);
        return [backward ? selectionOf(to, from) : selectionOf(from, to)];
      }
      const rows = backward ? [...target.ranges].reverse() : target.ranges;
      return rows.map((r) => selectionOf(rangeStart(r), rangeEnd(r)));
    });
  }

  /** A block on the grapheme at `head`; past the line's end, one character wide. */
  private caretDecoration(head: Pos): monaco.editor.IModelDeltaDecoration {
    const text = this.model.getLineContent(head.lineNumber);
    if (head.column - 1 < text.length) {
      return {
        range: new monaco.Range(
          head.lineNumber,
          head.column,
          head.lineNumber,
          nextGrapheme(text, head.column - 1) + 1,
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

  /** From the rows the window is scrolling to (`visibleViewLines`), not those drawn mid-animation. */
  scrollByViewLines(n: number): void {
    const first = this.geometry.visibleViewLines().first;
    const target = clamp(first + n, 1, this.geometry.viewLineCount());
    this.scrollToViewLine(target, "top");
  }

  /**
   * `"minimal"` is the window's own: Monaco's `revealPosition` keeps one
   * more row below the position than it needs (room for a horizontal
   * scrollbar this window has not got), so `L`, `j` onto the last row or a
   * `CTRL-D` that ends there scrolled a row. Here the window scrolls only
   * when the position's row is not on it with `editor.scroll_off` rows
   * (`cursorSurroundingLines`) on each side (`cursorRows`), by as little as
   * that takes, from where it is going (`visibleViewLines`); and sideways only when
   * lines do not wrap. `"place"` is that rule with at least `PLACE_LINES` on
   * each side, and the middle of the window where it does scroll.
   */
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
      // A row's scroll is immediate (Monaco's rule for its reveals): `j`
      // held on the last row never trails the cursor.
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

  /** Scroll sideways, as little as it takes, to show the grapheme at `pos`. */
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

  /** Run one of Monaco's commands at its cursors, the model writable for it. */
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
   * `writing` with none of Monaco's undo stops: its cursor controller asks
   * the model for one between words and kinds of edit, with no option not to.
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
   * Monaco's Enter, then what is ours of the lines it made, in one more edit
   * of the same undo step:
   *
   * - The blanks after each cursor go: its line is the indent and the text.
   * - Each line is as wide as was meant. Monaco reads and writes the indent
   *   as if a tab were as wide as an indent (`normalizeIndentation` takes
   *   `indentSize` alone), so where the two differ it is given that width,
   *   written with tabs of the tab width.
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

/** One caret per cursor at its head, the primary first. */
function caretsOf(set: CursorSet): monaco.Selection[] {
  return placesToSelections({
    cursors: set.cursors.map((c) => ({ head: c.head, anchor: c.head })),
    primary: set.primary,
  });
}
