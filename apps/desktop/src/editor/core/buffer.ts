/**
 * `TextBuffer`: the only way the engine reads or changes text (`docs/editor.md`
 * "Text and positions"). One contract suite (`bufferContract.suite.ts`) holds
 * both buffers to what it promises:
 * - **Edits.** Two ranges of a batch may touch (two inserts at one position
 *   land in the order given) but not overlap. An edit whose range is not a
 *   valid range of the buffer (a line or column out of bounds, an end before
 *   its start, a column inside a surrogate pair), or edits that overlap, throw
 *   and change nothing: Monaco would clamp them, and a clamped edit is a bug
 *   hidden. Inserted line ends become the buffer's EOL.
 * - **Versions.** A batch that changes text raises `getVersionId()` by one and
 *   sets the alternative version id to it. A batch whose every edit is an empty
 *   insert changes nothing at all: no version, no event and no undo group
 *   (`cursorsAfter` is still called, each inverse edit the same empty range).
 *   Undo and redo raise the version id too, but not the alternative one.
 * - **Undo groups.** Every batch since the last `pushStackElement` is one
 *   group, the first batch's `before` its cursors before, the last batch's
 *   `cursorsAfter` result its cursors after. A batch after an undo drops the
 *   redo stack and starts a new group.
 * - **Cursors.** Every `CursorPlaces` given or returned is in normal form;
 *   one that is not throws.
 * - **Events.** One `ContentChange` per batch that changes text, and one per
 *   undo or redo that does. A batch's is fired after `cursorsAfter` has
 *   returned (Monaco defers it), so a listener sees the batch whole.
 * - **Options.** Monaco's: tab size 4, indent size 4, spaces.
 */

import { clamp } from "../../model/clamp";
import type { Eol } from "../../model/eol";
import { type Indentation, byStart } from "../../model/languageRequests";
import { splitsPair } from "../../model/splitsPair";
import {
  type BufferId,
  type CursorPlaces,
  type Pos,
  type Range,
  type TextEdit,
  isIndexOf,
} from "./types";
import { withoutFinalLineEnd } from "./text";
import {
  comparePos,
  posEquals,
  range as fromTo,
  rangeEnd,
  rangeStart,
} from "./types";

/** What ends a line of a buffer, as Monaco's model reads it. */
export const LINE_BREAK = /\r\n|\r|\n/gu;

export function linesOf(text: string): string[] {
  return text.split(LINE_BREAK);
}

export type HistoryWay = "undo" | "redo";

export interface IndentOptions extends Indentation {
  readonly tabSize: number;
}

export interface Disposable {
  dispose(): void;
}

/** Monaco's `IModelContentChange`: one replaced range, in the coordinates before the batch. */
export interface ContentRangeChange extends TextEdit {
  /** The offset of `range`'s start, counting a line end as its length (1 or 2). */
  readonly rangeOffset: number;
  readonly rangeLength: number;
}

/**
 * Monaco's `IModelContentChangedEvent`, the fields an LSP client needs
 * (`textDocument/didChange`, incremental). The changes are ordered from the
 * end of the buffer to its start, so applying them one after another to the
 * text before gives the text after. For a batch they are its edits, as
 * Monaco orders them (`stringBuffer.ts`); for an undo or a redo only that
 * application is promised, not how the changes are split.
 */
export interface ContentChange {
  readonly versionId: number;
  readonly changes: readonly ContentRangeChange[];
  readonly eol: Eol;
  readonly isUndoing: boolean;
  readonly isRedoing: boolean;
}

export interface TextBuffer {
  readonly id: BufferId;
  getVersionId(): number;
  /** Equal again after undoing back to a version: not modified since then. */
  getAlternativeVersionId(): number;
  getLineCount(): number;
  getLineContent(lineNumber: number): string;
  getLineMaxColumn(lineNumber: number): number;
  /** The text of a valid range, line ends as the buffer's EOL. */
  getValueInRange(range: Range): string;
  getValue(): string;
  getEOL(): Eol;
  getOptions(): IndentOptions;
  /** As `ITextModel.updateOptions`; an indent size never set follows the tab size. */
  updateOptions(options: Partial<IndentOptions>): void;
  /**
   * As `ITextModel.pushEditOperations`: `edits` in the coordinates before any
   * of them, applied as one batch. `cursorsAfter` is given the inverse edits
   * (each range in the coordinates after the batch, its text the text it
   * replaced; in the order of `edits` when no two ranges touch, otherwise in
   * buffer order; of a thousand edits or more, one: Monaco's
   * `_reduceOperations`) and returns the cursors after.
   */
  pushEditOperations(
    before: CursorPlaces,
    edits: readonly TextEdit[],
    cursorsAfter: (inverse: readonly TextEdit[]) => CursorPlaces,
  ): void;
  pushStackElement(): void;
  /**
   * What is typed next goes on in the open undo group: Monaco's typing
   * closes no group before it.
   */
  joinTyping(): void;
  /** Close the open group and undo one group: the cursors it was made from, or `undefined` with nothing to undo and nothing changed. */
  undo(): CursorPlaces | undefined;
  /** Redo one group: the cursors after it, or `undefined` with nothing to redo. */
  redo(): CursorPlaces | undefined;
  onDidChangeContent(listener: (change: ContentChange) => void): Disposable;
}

// ---- the checks both buffers make -------------------------------------------

export type Lines = Pick<TextBuffer, "getLineCount" | "getLineContent">;

export type DocumentLines = Lines & Pick<TextBuffer, "getEOL">;

export function lineEnd(lines: Lines, lineNumber: number): Pos {
  return { lineNumber, column: lines.getLineContent(lineNumber).length + 1 };
}

export function lineWithin(lines: Lines, line: number): number {
  return clamp(line, 1, lines.getLineCount());
}

/**
 * Edits a host made to a buffer as its file is — the lines each ended,
 * the last one too (`page/hosts.ts` `asFileText`) — in the buffer's own
 * coordinates. The buffer holds the lines, not the final line end (`editor.end_of_line`),
 * so the position after it, the first column of the line past the last, is
 * the buffer's end, and a text put there ends with the line end the buffer
 * stands for: that one is dropped. An edit inserted after the final line
 * end starts with one instead (a line added after the last). Lines taken
 * out up to there go with the line end before them, which is then the
 * buffer's last. Any other edit is itself. They are given back by where they
 * start.
 */
export function fromDocument(
  lines: DocumentLines,
  edits: readonly TextEdit[],
): readonly TextEdit[] {
  const end = lineEnd(lines, lines.getLineCount());
  const past = { lineNumber: end.lineNumber + 1, column: 1 };
  const isPast = (p: Pos) => posEquals(p, past);
  const inBuffer = ({ range, text }: TextEdit): TextEdit => {
    if (!isPast(rangeEnd(range))) return { range, text };
    const start = rangeStart(range);
    if (isPast(start))
      return {
        range: fromTo(end, end),
        text: text === "" ? "" : lines.getEOL() + withoutFinalLineEnd(text),
      };
    const takesLines =
      text === "" && start.column === 1 && start.lineNumber > 1;
    return {
      range: fromTo(
        takesLines ? lineEnd(lines, start.lineNumber - 1) : start,
        end,
      ),
      text: withoutFinalLineEnd(text),
    };
  };
  const sorted = [...edits].sort(byStart);
  // What ends the text is said by the edit before, where the last one adds
  // to it or only takes out what follows it: the two are one.
  for (;;) {
    const after = sorted.at(-1);
    const before = sorted.at(-2);
    if (after === undefined || before === undefined) break;
    const start = rangeStart(after.range);
    if (
      !isPast(rangeEnd(after.range)) ||
      (after.text !== "" && !isPast(start)) ||
      !posEquals(rangeEnd(before.range), start)
    )
      break;
    sorted.splice(-2, 2, {
      range: fromTo(rangeStart(before.range), past),
      text: before.text + after.text,
    });
  }
  return sorted.map(inBuffer);
}

export const hasLine = (
  lines: Pick<Lines, "getLineCount">,
  lineNumber: number,
): boolean => lineNumber >= 1 && lineNumber <= lines.getLineCount();

/** Why `p` is not a position of `lines`, or `undefined` when it is one. */
export function invalidPos(lines: Lines, p: Pos): string | undefined {
  const { lineNumber, column } = p;
  if (!Number.isInteger(lineNumber) || !Number.isInteger(column)) {
    return `${String(lineNumber)}:${String(column)} is not a position`;
  }
  if (!hasLine(lines, lineNumber)) {
    return `line ${String(lineNumber)} is not in 1..${String(lines.getLineCount())}`;
  }
  const text = lines.getLineContent(lineNumber);
  if (column < 1 || column > text.length + 1) {
    return `column ${String(column)} is not in 1..${String(text.length + 1)} on line ${String(lineNumber)}`;
  }
  if (splitsPair(text, column - 1)) {
    return `${String(lineNumber)}:${String(column)} is inside a surrogate pair`;
  }
  return undefined;
}

export function checkRange(lines: Lines, r: Range): void {
  const start = rangeStart(r);
  const end = rangeEnd(r);
  const why = invalidPos(lines, start) ?? invalidPos(lines, end);
  if (why !== undefined) throw new Error(`not a range of the buffer: ${why}`);
  if (comparePos(start, end) > 0) {
    throw new Error(
      `not a range of the buffer: it ends (${String(r.endLineNumber)}:${String(r.endColumn)}) before it starts (${String(r.startLineNumber)}:${String(r.startColumn)})`,
    );
  }
}

/** Throws unless `places` is in normal form and every place is a position of `lines`. */
export function checkPlaces(lines: Lines, places: CursorPlaces): void {
  const { cursors, primary } = places;
  if (cursors.length === 0) throw new Error("cursors: there are none");
  if (!isIndexOf(primary, cursors.length)) {
    throw new Error(
      `cursors: the primary ${String(primary)} is not one of ${String(cursors.length)}`,
    );
  }
  cursors.forEach((cursor, i) => {
    const why =
      invalidPos(lines, cursor.head) ?? invalidPos(lines, cursor.anchor);
    if (why !== undefined) throw new Error(`cursor ${String(i)}: ${why}`);
    if (i > 0 && comparePos(cursors[i - 1].head, cursor.head) >= 0) {
      throw new Error(
        `cursors: not in normal form, cursor ${String(i)}'s head is not after cursor ${String(i - 1)}'s`,
      );
    }
  });
}
