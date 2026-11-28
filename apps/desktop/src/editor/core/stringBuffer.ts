/**
 * `StringBuffer`: the vitest double for `TextBuffer`, Monaco's `ITextModel`
 * semantics over an array of lines (`buffer.ts` states them;
 * `bufferContract.suite.ts` checks them against this and, in F7, against
 * `MonacoBuffer`).
 *
 * Where Monaco's behaviour is a detail an engine could come to depend on, it
 * is copied from Monaco 0.58's `pieceTreeTextBuffer.ts` and `editStack.ts`
 * rather than reinvented: the order edits are sorted in, the inverse edits'
 * ranges and order, which edits are no-ops, a batch of a thousand edits or
 * more becoming one, the line-end rule, and how undo groups open and close.
 */

import type {
  ContentChange,
  ContentRangeChange,
  Disposable,
  IndentOptions,
  TextBuffer,
} from "./buffer";
import { checkPlaces, checkRange } from "./buffer";
import { rangesAfter } from "./cursors";
import type { BufferId, CursorPlaces, Pos, Range, TextEdit } from "./types";
import { comparePos, rangeEnd, rangeStart } from "./types";

const LINE_BREAK = /\r\n|\r|\n/gu;

const DEFAULT_OPTIONS: IndentOptions = {
  tabSize: 4,
  indentSize: 4,
  insertSpaces: true,
};

/** An edit as the batch handles it (Monaco's `IValidatedEditOperation`). */
interface Operation {
  readonly sortIndex: number;
  readonly range: Range;
  readonly rangeOffset: number;
  readonly rangeLength: number;
  /** In the buffer's line ends. */
  readonly text: string;
}

interface Applied {
  readonly inverse: readonly TextEdit[];
  /** The event to fire, if the text changed. */
  readonly event: ContentChange | undefined;
  /** The edits as applied (line ends the buffer's), for a redo. */
  readonly forward: readonly TextEdit[];
}

/** One `pushEditOperations` inside a group. */
interface Step {
  readonly forward: readonly TextEdit[];
  readonly inverse: readonly TextEdit[];
}

interface Group {
  readonly before: CursorPlaces;
  readonly beforeAlternativeVersionId: number;
  readonly steps: Step[];
  after: CursorPlaces;
  afterAlternativeVersionId: number;
}

/** Monaco's `Range.compareRangesUsingEnds`. */
function compareRangesUsingEnds(a: Range, b: Range): number {
  return (
    comparePos(rangeEnd(a), rangeEnd(b)) ||
    comparePos(rangeStart(a), rangeStart(b))
  );
}

/** Monaco's rule: CRLF when most of the line breaks have a CR, else LF; LF with none. */
function detectEOL(text: string, fallback: "\n" | "\r\n"): "\n" | "\r\n" {
  const breaks = text.match(LINE_BREAK)?.length ?? 0;
  if (breaks === 0) return fallback;
  const returns = text.match(/\r/gu)?.length ?? 0;
  return returns > breaks / 2 ? "\r\n" : "\n";
}

export interface StringBufferOptions {
  readonly id?: BufferId;
  /** The line end of a text with none in it (Monaco's `defaultEOL`). */
  readonly defaultEOL?: "\n" | "\r\n";
  readonly options?: Partial<IndentOptions>;
}

export class StringBuffer implements TextBuffer {
  readonly id: BufferId;
  private lines: string[];
  private readonly eol: "\n" | "\r\n";
  private options: IndentOptions;
  /** Monaco's `indentSize: "tabSize"`: the indent size follows the tab size until it is set. */
  private indentSizeIsTabSize = true;
  private versionId = 1;
  private alternativeVersionId = 1;
  private readonly past: Group[] = [];
  private future: Group[] = [];
  /** Whether the last group of `past` still takes batches. */
  private open = false;
  private readonly listeners = new Set<(change: ContentChange) => void>();

  constructor(text: string, init: StringBufferOptions = {}) {
    this.id = init.id ?? 1;
    this.eol = detectEOL(text, init.defaultEOL ?? "\n");
    this.lines = text.split(LINE_BREAK);
    this.options = { ...DEFAULT_OPTIONS };
    if (init.options) this.updateOptions(init.options);
  }

  getVersionId(): number {
    return this.versionId;
  }

  getAlternativeVersionId(): number {
    return this.alternativeVersionId;
  }

  getLineCount(): number {
    return this.lines.length;
  }

  getLineContent(lineNumber: number): string {
    const text = this.lines[lineNumber - 1];
    if (!Number.isInteger(lineNumber) || text === undefined) {
      throw new Error(
        `line ${String(lineNumber)} is not in 1..${String(this.lines.length)}`,
      );
    }
    return text;
  }

  getLineMaxColumn(lineNumber: number): number {
    return this.getLineContent(lineNumber).length + 1;
  }

  getValueInRange(r: Range): string {
    checkRange(this, r);
    return this.getValue().slice(
      this.offsetAt(rangeStart(r)),
      this.offsetAt(rangeEnd(r)),
    );
  }

  getValue(): string {
    return this.lines.join(this.eol);
  }

  getEOL(): "\n" | "\r\n" {
    return this.eol;
  }

  getOptions(): IndentOptions {
    return { ...this.options };
  }

  updateOptions(options: Partial<IndentOptions>): void {
    for (const name of ["tabSize", "indentSize"] as const) {
      const value = options[name];
      if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
        throw new Error(`${name} ${String(value)} is not a positive integer`);
      }
    }
    if (options.indentSize !== undefined) this.indentSizeIsTabSize = false;
    const tabSize = options.tabSize ?? this.options.tabSize;
    this.options = {
      tabSize,
      indentSize: this.indentSizeIsTabSize
        ? tabSize
        : (options.indentSize ?? this.options.indentSize),
      insertSpaces: options.insertSpaces ?? this.options.insertSpaces,
    };
  }

  pushEditOperations(
    before: CursorPlaces,
    edits: readonly TextEdit[],
    cursorsAfter: (inverse: readonly TextEdit[]) => CursorPlaces,
  ): void {
    checkPlaces(this, before);
    const operations = this.prepare(edits);
    if (operations.every((op) => op.rangeLength === 0 && op.text === "")) {
      // Nothing changes: no version, no event and no undo group.
      const after = cursorsAfter(
        edits.map((each) => ({ range: each.range, text: "" })),
      );
      checkPlaces(this, after);
      return;
    }
    let group = this.open ? this.past[this.past.length - 1] : undefined;
    if (!group) {
      group = {
        before,
        beforeAlternativeVersionId: this.alternativeVersionId,
        steps: [],
        after: before,
        afterAlternativeVersionId: this.alternativeVersionId,
      };
      this.past.push(group);
      this.future = [];
      this.open = true;
    }
    const applied = this.apply(operations);
    group.steps.push({ forward: applied.forward, inverse: applied.inverse });
    group.afterAlternativeVersionId = this.alternativeVersionId;
    // As Monaco: the cursors after are computed before the event is fired.
    try {
      const after = cursorsAfter(applied.inverse);
      checkPlaces(this, after);
      group.after = after;
    } finally {
      this.emit(applied.event);
    }
  }

  pushStackElement(): void {
    this.open = false;
  }

  undo(): CursorPlaces | undefined {
    this.open = false;
    const group = this.past.pop();
    if (!group) return undefined;
    this.replay(
      [...group.steps].reverse().map((step) => step.inverse),
      "undo",
      group.beforeAlternativeVersionId,
    );
    this.future.push(group);
    return group.before;
  }

  redo(): CursorPlaces | undefined {
    const group = this.future.pop();
    if (!group) return undefined;
    this.replay(
      group.steps.map((step) => step.forward),
      "redo",
      group.afterAlternativeVersionId,
    );
    this.past.push(group);
    this.open = false;
    return group.after;
  }

  onDidChangeContent(listener: (change: ContentChange) => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  // ---- the batch ------------------------------------------------------------

  /** Validate, normalise and sort a batch; throws (changing nothing) on a bad range or an overlap. */
  private prepare(edits: readonly TextEdit[]): Operation[] {
    const operations = edits.map((edit, sortIndex): Operation => {
      checkRange(this, edit.range);
      const start = this.offsetAt(rangeStart(edit.range));
      return {
        sortIndex,
        range: edit.range,
        rangeOffset: start,
        rangeLength: this.offsetAt(rangeEnd(edit.range)) - start,
        text: edit.text.replace(LINE_BREAK, this.eol),
      };
    });
    operations.sort(
      (a, b) =>
        compareRangesUsingEnds(a.range, b.range) || a.sortIndex - b.sortIndex,
    );
    for (let i = 0; i + 1 < operations.length; i++) {
      if (
        comparePos(
          rangeStart(operations[i + 1].range),
          rangeEnd(operations[i].range),
        ) < 0
      ) {
        throw new Error(
          `overlapping edits: ${JSON.stringify(operations[i].range)} and ${JSON.stringify(operations[i + 1].range)}`,
        );
      }
    }
    return operations;
  }

  /** Apply a prepared batch: the version, the event, the inverse edits. */
  private apply(sorted: Operation[]): Applied {
    const touching = sorted.some(
      (op, i) =>
        i + 1 < sorted.length &&
        comparePos(rangeStart(sorted[i + 1].range), rangeEnd(op.range)) === 0,
    );
    // Monaco's `_reduceOperations`: a thousand edits or more become one.
    const operations = sorted.length < 1000 ? sorted : [this.single(sorted)];
    const inverseRanges = rangesAfter(operations);
    const inverse = operations.map((op, i) => ({
      sortIndex: op.sortIndex,
      edit: { range: inverseRanges[i], text: this.getValueInRange(op.range) },
    }));
    if (!touching) inverse.sort((a, b) => a.sortIndex - b.sortIndex);

    const descending = [...operations].sort(
      (a, b) =>
        -compareRangesUsingEnds(a.range, b.range) || b.sortIndex - a.sortIndex,
    );
    let value = this.getValue();
    const changes: ContentRangeChange[] = [];
    for (const op of descending) {
      if (op.text.length === 0 && op.rangeLength === 0) continue;
      value =
        value.slice(0, op.rangeOffset) +
        op.text +
        value.slice(op.rangeOffset + op.rangeLength);
      changes.push({
        range: op.range,
        rangeOffset: op.rangeOffset,
        rangeLength: op.rangeLength,
        text: op.text,
      });
    }
    return {
      event: this.commit(value, changes, false, false),
      inverse: inverse.map((each) => each.edit),
      forward: operations.map((op) => ({ range: op.range, text: op.text })),
    };
  }

  /** Monaco's `_toSingleEditOperation`: one edit over the whole span of a sorted batch. */
  private single(operations: readonly Operation[]): Operation {
    const first = operations[0].range;
    const last = operations[operations.length - 1].range;
    const span: Range = {
      startLineNumber: first.startLineNumber,
      startColumn: first.startColumn,
      endLineNumber: last.endLineNumber,
      endColumn: last.endColumn,
    };
    let text = "";
    let from = rangeStart(first);
    for (const op of operations) {
      text +=
        this.getValueInRange({
          startLineNumber: from.lineNumber,
          startColumn: from.column,
          endLineNumber: op.range.startLineNumber,
          endColumn: op.range.startColumn,
        }) + op.text;
      from = rangeEnd(op.range);
    }
    const start = this.offsetAt(rangeStart(span));
    return {
      sortIndex: 0,
      range: span,
      rangeOffset: start,
      rangeLength: this.offsetAt(rangeEnd(span)) - start,
      text,
    };
  }

  /** Undo or redo: batches of edits applied in turn, one event for all of them. */
  private replay(
    batches: readonly (readonly TextEdit[])[],
    kind: "undo" | "redo",
    alternativeVersionId: number,
  ): void {
    const old = this.getValue();
    let value = old;
    for (const batch of batches) {
      const ops = batch
        .map((edit, index) => ({
          index,
          start: offsetIn(value, this.eol, rangeStart(edit.range)),
          end: offsetIn(value, this.eol, rangeEnd(edit.range)),
          text: edit.text,
        }))
        // From the end, and of two at one place the later first, so that
        // inserts at one position land in their order.
        .sort(
          (a, b) => b.start - a.start || b.end - a.end || b.index - a.index,
        );
      for (const op of ops) {
        value = value.slice(0, op.start) + op.text + value.slice(op.end);
      }
    }
    const changes = value === old ? [] : [this.difference(old, value)];
    const event = this.commit(value, changes, kind === "undo", kind === "redo");
    this.alternativeVersionId = alternativeVersionId;
    this.emit(event);
  }

  /** One change from `old` to `next`: what lies between their common start and end. */
  private difference(old: string, next: string): ContentRangeChange {
    let prefix = 0;
    const most = Math.min(old.length, next.length);
    while (prefix < most && old[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < most - prefix &&
      old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
    ) {
      suffix++;
    }
    // Never between the halves of a CRLF or of a surrogate pair.
    const splits = (text: string, at: number) => {
      const before = text.charCodeAt(at - 1);
      const after = text.charCodeAt(at);
      return (
        (before === 0x0d && after === 0x0a) ||
        (before >= 0xd800 &&
          before <= 0xdbff &&
          after >= 0xdc00 &&
          after <= 0xdfff)
      );
    };
    while (prefix > 0 && (splits(old, prefix) || splits(next, prefix))) {
      prefix--;
    }
    while (
      suffix > 0 &&
      (splits(old, old.length - suffix) || splits(next, next.length - suffix))
    ) {
      suffix--;
    }
    const start = this.posAt(prefix);
    const end = this.posAt(old.length - suffix);
    return {
      range: {
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      },
      rangeOffset: prefix,
      rangeLength: old.length - suffix - prefix,
      text: next.slice(prefix, next.length - suffix),
    };
  }

  /** Take the new text; with changes, raise the version: the event to fire. */
  private commit(
    value: string,
    changes: readonly ContentRangeChange[],
    isUndoing: boolean,
    isRedoing: boolean,
  ): ContentChange | undefined {
    if (changes.length === 0) return undefined;
    this.lines = value.split(this.eol);
    this.versionId += 1;
    this.alternativeVersionId = this.versionId;
    return {
      versionId: this.versionId,
      changes,
      eol: this.eol,
      isUndoing,
      isRedoing,
    };
  }

  private emit(event: ContentChange | undefined): void {
    if (!event) return;
    for (const listener of [...this.listeners]) listener(event);
  }

  // ---- offsets --------------------------------------------------------------

  private offsetAt(p: Pos): number {
    let offset = 0;
    for (let line = 1; line < p.lineNumber; line++) {
      offset += this.lines[line - 1].length + this.eol.length;
    }
    return offset + p.column - 1;
  }

  /** The position of an offset of the current text. */
  private posAt(offset: number): Pos {
    let rest = offset;
    for (let line = 1; line <= this.lines.length; line++) {
      const length = this.lines[line - 1].length;
      if (rest <= length) return { lineNumber: line, column: rest + 1 };
      rest -= length + this.eol.length;
    }
    throw new Error(`offset ${String(offset)} is past the end of the buffer`);
  }
}

/** The offset of `p` in `value`, whose lines end with `eol`. */
function offsetIn(value: string, eol: string, p: Pos): number {
  let offset = 0;
  for (let line = 1; line < p.lineNumber; line++) {
    const next = value.indexOf(eol, offset);
    if (next < 0)
      throw new Error(`line ${String(p.lineNumber)} is past the end`);
    offset = next + eol.length;
  }
  return offset + p.column - 1;
}
