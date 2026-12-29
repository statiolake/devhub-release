/**
 * `MonacoBuffer`: the engine's `TextBuffer` (`core/buffer.ts`) over Monaco's
 * own `ITextModel` (`docs/editor.md` "Text and positions"). There is no text
 * of DevHub's own: this passes every call through, and does only what the
 * contract asks beyond Monaco's behaviour, as `core/bufferContract.suite.ts`
 * checks against a real model (`buffer.test.ts`):
 *
 * - Ranges, overlaps and cursors are checked before Monaco is called: Monaco
 *   clamps a bad range, and pushes an undo element before it finds an overlap.
 * - A throw from the cursors-after computer is caught and rethrown after the
 *   call (Monaco would catch it and report it as an unexpected error).
 * - A batch of empty inserts is not passed on: Monaco would push an undo
 *   element for it whose cursors an undo could not report.
 * - The cursors an undo or redo restores are read from the model's internal
 *   content event, inside the synchronous `model.undo()`; the public
 *   `onDidChangeContent` does not carry them. That internal use is here and
 *   nowhere else (`ModelInternals`). An undo whose changes cancel out fires
 *   no event: it is gone over to the step before.
 *
 * `CursorPlaces` become Monaco `Selection`s with the primary first, and come
 * back sorted by head with the primary's index.
 */

import type { Eol } from "../../model/eol";
import { compareRangesUsingEnds, overlapIn } from "../core/cursors";
import type {
  ContentChange,
  Disposable,
  IndentOptions,
  TextBuffer,
} from "../core/buffer";
import { checkPlaces, checkRange } from "../core/buffer";
import type {
  BufferId,
  CursorPlace,
  CursorPlaces,
  Pos,
  Range,
  TextEdit,
} from "../core/types";
import { primaryFirst, comparePos, isEmptyRange } from "../core/types";
import { monaco } from "./load";

/** The one internal of `ITextModel` the buffer reads: the raw content event. */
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

/** Engine places as Monaco selections: the primary first. */
export function placesToSelections(places: CursorPlaces): monaco.Selection[] {
  return primaryFirst(places).map((c) => selectionOf(c.anchor, c.head));
}

/** Monaco selections (the primary first) as places: sorted by head, equal heads merged. */
export function selectionsToPlaces(
  selections: readonly monaco.ISelection[],
): CursorPlaces {
  if (selections.length === 0) {
    throw new Error("MonacoBuffer: Monaco gave no selections");
  }
  const all: CursorPlace[] = selections.map((s) => ({
    head: { lineNumber: s.positionLineNumber, column: s.positionColumn },
    anchor: {
      lineNumber: s.selectionStartLineNumber,
      column: s.selectionStartColumn,
    },
  }));
  const primary = all[0];
  const sorted = [...all].sort((a, b) => comparePos(a.head, b.head));
  const cursors: CursorPlace[] = [];
  let primaryIndex = 0;
  for (const c of sorted) {
    const last = cursors.at(-1);
    if (last && comparePos(last.head, c.head) === 0) {
      if (c === primary) {
        cursors[cursors.length - 1] = c;
        primaryIndex = cursors.length - 1;
      }
      continue;
    }
    cursors.push(c);
    if (c === primary) primaryIndex = cursors.length - 1;
  }
  return { cursors, primary: primaryIndex };
}

/** A range as one of ours: its four numbers, and nothing of Monaco's. */
export function plainRange(r: monaco.IRange): Range {
  return {
    startLineNumber: r.startLineNumber,
    startColumn: r.startColumn,
    endLineNumber: r.endLineNumber,
    endColumn: r.endColumn,
  };
}

/** A model's change as `ContentChange`, once per change (`onDidChangeContent`). */
const told = new WeakMap<object, ContentChange>();

let outside = 0;

/** An id for a buffer that is not the session's (a page's view, a command line's): below the session's, which start at 1. */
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
    if (
      !Number.isInteger(lineNumber) ||
      lineNumber < 1 ||
      lineNumber > this.model.getLineCount()
    ) {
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
      // Nothing changes: no version, no event, no undo group.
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
    this.model.pushStackElement();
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

  /**
   * Run an undo or a redo, and read the cursors it restores from the raw
   * event. A step whose changes cancel out (`Rx<BS>`) has no event: it is
   * gone over to the next.
   */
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
   * Every `MonacoBuffer` over one model (a window each) hands its listeners
   * the same `ContentChange` for one change of the model: the engines hear
   * it once per buffer (`EditorHub.changed`).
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
 * The `TextBuffer` one engine is given: the buffer's model, with the
 * engine's content listener ended when the engine is (an engine has no
 * `dispose`; its listener would otherwise outlive it on a model that does).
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

/** A model for `text`, as the contract's maker builds buffers: Monaco's EOL rule, a default. */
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
