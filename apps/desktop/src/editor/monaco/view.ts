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
 * - **The IME switch** is `options.ts`' `inputEditable`.
 *
 * Whether a caret is the filled block or a hollow one is the window host's
 * `devhub-window-active` class (the current window while the page has the
 * keys; `EditorController.syncActive`), not a decoration: the decorations
 * stay the same, so the switch needs no new `showCursors`.
 *
 * The look is the page's stylesheet's (`page/editor.css`): the classes here
 * (`OWN_CARETS`, `devhub-caret`, `devhub-caret-eol`, `devhub-highlight-*`),
 * coloured by the theme's custom properties (`--devhub-editor-caret`,
 * `--devhub-editor-highlight`, …).
 */

import type { CursorSet, Mode, Pos, Range } from "../core/types";
import { comparePos } from "../core/types";
import { isVisual } from "../core/cursors";
import { nextGrapheme } from "../core/text";
import { selectionTarget } from "../core/targets";
import type {
  Folding,
  HighlightKind,
  InsertPrimitives,
  ViewPos,
  WindowView,
} from "../core/view";
import { placesToSelections, selectionsToPlaces } from "./buffer";
import { monaco } from "./load";
import { inputEditable } from "./options";
import { MonacoFolding } from "./viewFolding";
import { ViewGeometry } from "./viewGeometry";

/**
 * The class on the editor's container (the window's host) while the carets
 * are DevHub's. Never on Monaco's own root (`getDomNode()`): Monaco rewrites
 * that node's `className` whole on a focus, option or theme change, which
 * dropped the class and let its line caret show beside the block.
 */
export const OWN_CARETS = "devhub-own-carets";

const IMMEDIATE = monaco.editor.ScrollType.Immediate;

function selection(anchor: Pos, head: Pos): monaco.Selection {
  return new monaco.Selection(
    anchor.lineNumber,
    anchor.column,
    head.lineNumber,
    head.column,
  );
}

function start(r: Range): Pos {
  return { lineNumber: r.startLineNumber, column: r.startColumn };
}

function end(r: Range): Pos {
  return { lineNumber: r.endLineNumber, column: r.endColumn };
}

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
  }

  private get model(): monaco.editor.ITextModel {
    const model = this.editor.getModel();
    if (!model) throw new Error("MonacoView: the editor has no model");
    return model;
  }

  // ---- geometry ----------------------------------------------------------------

  modelToView(p: Pos): ViewPos {
    return this.geometry.modelToView(p);
  }
  viewToModel(p: ViewPos): Pos {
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
  visibleViewLines(): { first: number; last: number } {
    return this.geometry.visibleViewLines();
  }
  xOf(p: Pos): number {
    return this.geometry.xOf(p);
  }
  positionAtX(viewLine: number, x: number): Pos {
    return this.geometry.positionAtX(viewLine, x);
  }

  // ---- cursors -------------------------------------------------------------------

  showCursors(set: CursorSet, mode: Mode): void {
    const node = this.editor.getContainerDomNode();
    if (mode === "insert" || mode === "replace") {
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
    if (mode !== "visual" && mode !== "visualLine" && mode !== "visualBlock") {
      throw new Error(`MonacoView: ${mode} is not a visual mode`);
    }
    const model = this.model;
    const tabSize = model.getOptions().tabSize;
    const lines = {
      getLineCount: () => model.getLineCount(),
      getLineContent: (n: number) => model.getLineContent(n),
    };
    const order = [
      set.cursors[set.primary],
      ...set.cursors.filter((_, i) => i !== set.primary),
    ];
    return order.flatMap((c) => {
      const backward = comparePos(c.head, c.anchor) < 0;
      const target = selectionTarget(
        lines,
        c.anchor,
        c.head,
        mode,
        tabSize,
        c.wantX === "eol",
      );
      if (target.type === "char") {
        const r = target.range;
        return [
          backward ? selection(end(r), start(r)) : selection(start(r), end(r)),
        ];
      }
      if (target.type === "line") {
        const from = { lineNumber: target.startLine, column: 1 };
        const to = {
          lineNumber: target.endLine,
          column: model.getLineMaxColumn(target.endLine),
        };
        return [backward ? selection(to, from) : selection(from, to)];
      }
      const rows = backward ? [...target.ranges].reverse() : target.ranges;
      return rows.map((r) => selection(start(r), end(r)));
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

  scrollToViewLine(viewLine: number, at: "top" | "center" | "bottom"): void {
    this.editor.setScrollTop(
      this.geometry.scrollTopFor(viewLine, at),
      IMMEDIATE,
    );
  }

  scrollByViewLines(n: number): void {
    const first = this.geometry.visibleViewLines().first;
    const target = Math.max(
      1,
      Math.min(first + n, this.geometry.viewLineCount()),
    );
    this.scrollToViewLine(target, "top");
  }

  reveal(pos: Pos, how: "minimal" | "centerIfOutside"): void {
    if (how === "minimal") this.editor.revealPosition(pos, IMMEDIATE);
    else this.editor.revealPositionInCenterIfOutsideViewport(pos, IMMEDIATE);
  }

  // ---- input ---------------------------------------------------------------------

  setInputEditable(editable: boolean): void {
    this.editor.updateOptions(inputEditable(editable));
  }

  /** Run one of Monaco's commands at its cursors, the model writable for it. */
  private command(handlerId: string, payload?: unknown): void {
    const readOnly = this.editor.getOption(monaco.editor.EditorOption.readOnly);
    if (readOnly) this.editor.updateOptions({ readOnly: false });
    try {
      this.editor.trigger("keyboard", handlerId, payload);
    } finally {
      if (readOnly) this.editor.updateOptions({ readOnly: true });
    }
  }

  readonly insert: InsertPrimitives = {
    type: (text) => {
      this.command("type", { text });
    },
    newline: () => {
      this.command("type", { text: "\n" });
    },
    deleteLeft: () => {
      this.command("deleteLeft");
    },
    deleteRight: () => {
      this.command("deleteRight");
    },
    tab: () => {
      this.command("tab");
    },
    outdent: () => {
      this.command("outdent");
    },
    cursors: () => selectionsToPlaces(this.editor.getSelections() ?? []),
  };
}

/** One caret per cursor at its head, the primary first. */
function caretsOf(set: CursorSet): monaco.Selection[] {
  return placesToSelections({
    cursors: set.cursors.map((c) => ({ head: c.head, anchor: c.head })),
    primary: set.primary,
  });
}
