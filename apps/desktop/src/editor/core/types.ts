/**
 * The core's vocabulary (`docs/editor.md` "The core model"). Frozen by F1:
 * every later task builds on these shapes.
 *
 * Positions are Monaco's: 1-based `lineNumber` and `column`, the column
 * counting UTF-16 code units, and a range's end exclusive. A position is
 * between two code units; `column` 1 is before the first character and
 * `getLineMaxColumn(line)` (the length plus one) after the last.
 */

/** The buffer's number in the session: given once, never reused. */
export type BufferId = number;

/** Monaco's `IPosition`. */
export interface Pos {
  readonly lineNumber: number;
  readonly column: number;
}

/** Monaco's `IRange`: from the start position up to the end position. */
export interface Range {
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
}

/** Monaco's `IIdentifiedSingleEditOperation`, the fields the engine uses. */
export interface TextEdit {
  readonly range: Range;
  readonly text: string;
}

/**
 * Where one cursor is, as a buffer keeps it: Monaco's `Selection`, read as
 * `head` (the selection's position) and `anchor` (its selection start).
 * Outside visual mode `anchor` equals `head`.
 */
export interface CursorPlace {
  readonly head: Pos;
  readonly anchor: Pos;
}

/**
 * One cursor of the engine: its place, and curswant.
 *
 * curswant is a horizontal visual x in pixels (`View.xOf`), or `"eol"` after
 * `$`. It is the engine's alone: a buffer keeps no curswant, so the cursors a
 * buffer gives back (undo, redo) are `CursorPlace`s, and the engine sets
 * their `wantX` again from where they land.
 */
export interface Cursor extends CursorPlace {
  readonly wantX: number | "eol";
}

/**
 * Cursors as a buffer keeps them: at least one, in normal form (sorted by
 * head, no two heads equal; `cursors.ts` normalises), and which is the
 * primary.
 */
export interface CursorPlaces {
  readonly cursors: readonly CursorPlace[];
  readonly primary: number;
}

/** The engine's cursors: a `CursorPlaces` whose cursors carry curswant. */
export interface CursorSet extends CursorPlaces {
  readonly cursors: readonly Cursor[];
}

export type Mode =
  | "normal"
  | "insert"
  | "replace"
  | "visual"
  | "visualLine"
  | "visualBlock";

/** One key in Vim notation (`j`, `<C-w>`, `<D-s>`, `<Esc>`, `<lt>`); `keys.ts` parses it. */
export type Key = string;

/** What a register holds (`docs/editor.md` "Registers"). */
export interface RegisterValue {
  readonly type: "char" | "line" | "block";
  /** One entry per cursor that produced it; each a list of lines (Vim's internal form). */
  readonly values: readonly (readonly string[])[];
}

// ---- positions -------------------------------------------------------------

export function pos(lineNumber: number, column: number): Pos {
  return { lineNumber, column };
}

/** Negative when `a` is before `b`, zero when equal, positive after. */
export function comparePos(a: Pos, b: Pos): number {
  return a.lineNumber === b.lineNumber
    ? a.column - b.column
    : a.lineNumber - b.lineNumber;
}

export function posEquals(a: Pos, b: Pos): boolean {
  return a.lineNumber === b.lineNumber && a.column === b.column;
}

export function range(start: Pos, end: Pos): Range {
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

export function rangeStart(r: Range): Pos {
  return { lineNumber: r.startLineNumber, column: r.startColumn };
}

export function rangeEnd(r: Range): Pos {
  return { lineNumber: r.endLineNumber, column: r.endColumn };
}

export function isEmptyRange(r: Range): boolean {
  return r.startLineNumber === r.endLineNumber && r.startColumn === r.endColumn;
}

/** A place with no selection: anchor and head at `p`. */
export function caret(p: Pos): CursorPlace {
  return { head: p, anchor: p };
}
