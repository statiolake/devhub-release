/**
 * `MonacoBuffer`: the engine's `TextBuffer` over Monaco's `ITextModel`, almost
 * a pass-through. `docs/editor.md` "Text and positions" says what it does
 * besides, and why.
 */

import type { Eol } from "../../model/eol";
import {
  compareRangesUsingEnds,
  overlapIn,
  placesInOrder,
} from "../core/cursors";
import type {
  ContentChange,
  Disposable,
  IndentOptions,
  TextBuffer,
} from "../core/buffer";
import { checkPlaces, checkRange, hasLine } from "../core/buffer";
import type {
  BufferId,
  CursorPlaces,
  Pos,
  Range,
  TextEdit,
} from "../core/types";
import { primaryFirst, isEmptyRange } from "../core/types";
import { monaco } from "./load";

interface ModelInternals {
  readonly _eventEmitter: {
    event(
      listener: (e: {
        readonly rawContentChangedEvent: {
          readonly resultingSelection: readonly monaco.Selection[] | null;
        };
      }) => void,
    ): monaco.IDisposable;
  };
}

/**
 * The lines of `model` whose auto-indent, alone on them, the next edit near
 * the cursors takes away (Monaco's `trimAutoWhitespace`, an internal of it).
 */
export function setAutoIndents(
  model: monaco.editor.ITextModel,
  lines: readonly number[],
): void {
  (
    model as unknown as { _trimAutoWhitespaceLines: number[] | null }
  )._trimAutoWhitespaceLines =
    lines.length > 0 ? [...lines].sort((a, b) => b - a) : null;
}

export function selectionOf(anchor: Pos, head: Pos): monaco.Selection {
  return new monaco.Selection(
    anchor.lineNumber,
    anchor.column,
    head.lineNumber,
    head.column,
  );
}

export function placesToSelections(places: CursorPlaces): monaco.Selection[] {
  return primaryFirst(places).map((c) => selectionOf(c.anchor, c.head));
}

/** `selections`: the primary first, as Monaco gives them. */
export function selectionsToPlaces(
  selections: readonly monaco.ISelection[],
): CursorPlaces {
  if (selections.length === 0) {
    throw new Error("MonacoBuffer: Monaco gave no selections");
  }
  return placesInOrder(
    selections.map((s) => ({
      head: { lineNumber: s.positionLineNumber, column: s.positionColumn },
      anchor: {
        lineNumber: s.selectionStartLineNumber,
        column: s.selectionStartColumn,
      },
    })),
  );
}

export function plainRange(r: monaco.IRange): Range {
  return {
    startLineNumber: r.startLineNumber,
    startColumn: r.startColumn,
    endLineNumber: r.endLineNumber,
    endColumn: r.endColumn,
  };
}

/** By Monaco's event. */
const told = new WeakMap<object, ContentChange>();

let outside = 0;

/**
 * For a buffer that is not the session's (a page's view, a command line's):
 * below the session's, which start at 1.
 */
export function outsideBufferId(): BufferId {
  outside -= 1;
  return outside;
}

export class MonacoBuffer implements TextBuffer {
  constructor(
    readonly id: BufferId,
    readonly model: monaco.editor.ITextModel,
  ) {}

  getVersionId(): number {
    return this.model.getVersionId();
  }

  getAlternativeVersionId(): number {
    return this.model.getAlternativeVersionId();
  }

  getLineCount(): number {
    return this.model.getLineCount();
  }

  private checkLine(lineNumber: number): void {
    if (!Number.isInteger(lineNumber) || !hasLine(this.model, lineNumber)) {
      throw new Error(
        `MonacoBuffer: line ${String(lineNumber)} is not in 1..${String(this.model.getLineCount())}`,
      );
    }
  }

  getLineContent(lineNumber: number): string {
    this.checkLine(lineNumber);
    return this.model.getLineContent(lineNumber);
  }

  getLineMaxColumn(lineNumber: number): number {
    this.checkLine(lineNumber);
    return this.model.getLineMaxColumn(lineNumber);
  }

  getValueInRange(range: Range): string {
    checkRange(this, range);
    return this.model.getValueInRange(range);
  }

  getValue(): string {
    return this.model.getValue();
  }

  getEOL(): Eol {
    const eol = this.model.getEOL();
    if (eol !== "\n" && eol !== "\r\n") {
      throw new Error(`MonacoBuffer: a line end ${JSON.stringify(eol)}`);
    }
    return eol;
  }

  getOptions(): IndentOptions {
    const o = this.model.getOptions();
    return {
      tabSize: o.tabSize,
      indentSize: o.indentSize,
      insertSpaces: o.insertSpaces,
    };
  }

  updateOptions(options: Partial<IndentOptions>): void {
    this.model.updateOptions(options);
  }

  pushEditOperations(
    before: CursorPlaces,
    edits: readonly TextEdit[],
    cursorsAfter: (inverse: readonly TextEdit[]) => CursorPlaces,
  ): void {
    checkPlaces(this, before);
    for (const e of edits) checkRange(this, e.range);
    const sorted = [...edits].sort((a, b) =>
      compareRangesUsingEnds(a.range, b.range),
    );
    if (overlapIn(sorted.map((e) => e.range)) !== undefined)
      throw new Error("MonacoBuffer: edits overlap");
    if (edits.every((e) => e.text === "" && isEmptyRange(e.range))) {
      checkPlaces(
        this,
        cursorsAfter(edits.map((e) => ({ range: e.range, text: "" }))),
      );
      return;
    }
    let failure: { error: unknown } | undefined;
    this.model.pushEditOperations(
      placesToSelections(before),
      edits.map((e) => ({ range: monaco.Range.lift(e.range), text: e.text })),
      (inverse) => {
        try {
          const after = cursorsAfter(
            inverse.map((x) => ({ range: plainRange(x.range), text: x.text })),
          );
          checkPlaces(this, after);
          return placesToSelections(after);
        } catch (error) {
          failure = { error };
          return null;
        }
      },
    );
    if (failure) throw failure.error;
  }

  pushStackElement(): void {
    const model: Partial<monaco.editor.ITextModel> = this.model;
    // The group ends here after all: the next typing joins nothing.
    delete model.pushStackElement;
    this.model.pushStackElement();
  }

  joinTyping(): void {
    // Monaco's cursor controller asks the model for a stop before the first
    // thing typed, with no option not to: that one is not made. The model's own
    // method is there again for the next.
    const model: Partial<monaco.editor.ITextModel> = this.model;
    model.pushStackElement = () => {
      delete model.pushStackElement;
    };
  }

  undo(): CursorPlaces | undefined {
    return this.restoring(
      "undo",
      () => this.model.canUndo(),
      () => this.model.undo(),
    );
  }

  redo(): CursorPlaces | undefined {
    return this.restoring(
      "redo",
      () => this.model.canRedo(),
      () => this.model.redo(),
    );
  }

  /** A step whose changes cancel out (`Rx<BS>`) restores none. */
  private restoring(
    what: string,
    can: () => boolean,
    run: () => void | Promise<void>,
  ): CursorPlaces | undefined {
    let restored: readonly monaco.Selection[] | null = null;
    const internals = this.model as unknown as ModelInternals;
    const listening = internals._eventEmitter.event((e) => {
      restored = e.rawContentChangedEvent.resultingSelection;
    });
    try {
      while (restored === null && can())
        if (run() !== undefined)
          throw new Error(
            `MonacoBuffer: the ${what} did not run synchronously`,
          );
    } finally {
      listening.dispose();
    }
    return restored === null ? undefined : selectionsToPlaces(restored);
  }

  /**
   * Every `MonacoBuffer` over one model (a window each) gives its listeners the
   * same `ContentChange` for one change: the engines hear it once per buffer
   * (`EditorHub.changed`).
   */
  onDidChangeContent(listener: (change: ContentChange) => void): Disposable {
    return this.model.onDidChangeContent((e) => {
      let change = told.get(e);
      if (!change) {
        change = {
          versionId: e.versionId,
          eol: e.eol === "\r\n" ? "\r\n" : "\n",
          isUndoing: e.isUndoing,
          isRedoing: e.isRedoing,
          changes: e.changes.map((c) => ({
            range: plainRange(c.range),
            rangeOffset: c.rangeOffset,
            rangeLength: c.rangeLength,
            text: c.text,
          })),
        };
        told.set(e, change);
      }
      listener(change);
    });
  }
}

/**
 * Its content listeners end with the engine it is given: an engine has no
 * `dispose`, and its model may outlive it.
 */
export class EngineBuffer extends MonacoBuffer {
  private readonly listeners: Disposable[] = [];

  override onDidChangeContent(
    listener: (change: ContentChange) => void,
  ): Disposable {
    const subscription = super.onDidChangeContent(listener);
    this.listeners.push(subscription);
    return subscription;
  }

  dispose(): void {
    for (const one of this.listeners.splice(0)) one.dispose();
  }
}

export function createModel(
  text: string,
  init: {
    readonly defaultEOL?: Eol;
    readonly language?: string;
  } = {},
): monaco.editor.ITextModel {
  const model = monaco.editor.createModel(text, init.language);
  if (init.defaultEOL === "\r\n" && !/[\r\n]/u.test(text)) {
    model.setEOL(monaco.editor.EndOfLineSequence.CRLF);
  }
  return model;
}
