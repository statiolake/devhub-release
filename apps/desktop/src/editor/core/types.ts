/**
 * The core's vocabulary (`docs/editor.md` "The core model").
 *
 * Positions are Monaco's: 1-based `lineNumber` and `column`, the column
 * counting UTF-16 code units, and a range's end exclusive. A position is
 * between two code units; `column` 1 is before the first character and
 * `getLineMaxColumn(line)` (the length plus one) after the last.
 */

import type { Key } from "../../model/vimKeys";
import type {
  Pos,
  Range,
  TextEdit,
} from "../../../../../packages/extension-api/devhub";

/** The buffer's number in the session: given once, never reused. */
export type BufferId = number;

/**
 * A position, a range and an edit are the ones an extension names too
 * (`@devhub/api`), declared there.
 */
export type { Pos, Range, TextEdit };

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

export const VISUAL_MODES = ["visual", "visualLine", "visualBlock"] as const;
export type VisualMode = (typeof VISUAL_MODES)[number];

export function isVisual(mode: Mode): mode is VisualMode {
  return VISUAL_MODES.some((one) => one === mode);
}

/** The modes text is typed in. */
export function isTyping(mode: Mode): mode is "insert" | "replace" {
  return mode === "insert" || mode === "replace";
}

export type Mode = "normal" | "insert" | "replace" | VisualMode;

export type { Key };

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

/** The two places, the earlier first. */
export function order(a: Pos, b: Pos): [Pos, Pos] {
  return comparePos(a, b) <= 0 ? [a, b] : [b, a];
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

/** One cursor alone, at `p`, nothing selected. */
export function oneCaret(p: Pos): CursorPlaces {
  return { cursors: [caret(p)], primary: 0 };
}

/** Where a set's cursors are, and nothing else of them. */
export function placesOf(set: CursorPlaces): CursorPlaces {
  return {
    cursors: set.cursors.map((c) => ({ head: c.head, anchor: c.anchor })),
    primary: set.primary,
  };
}
