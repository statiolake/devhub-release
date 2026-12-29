/**
 * The core's vocabulary (`docs/editor.md` "The core model").
 *
 * Positions are Monaco's: 1-based `lineNumber` and `column`, the column
 * counting UTF-16 code units, and a range's end exclusive. A position is
 * between two code units; `column` 1 is before the first character and
 * `getLineMaxColumn(line)` (the length plus one) after the last.
 */

import { isOneOf } from "../../model/oneOf";
import type { CursorPlace, CursorPlaces } from "../../model/cursorPlaces";
import { rangeEnd, rangeStart } from "../../model/rangeInLine";
import type { Key } from "../../model/vimKeys";
import type {
  Pos,
  Range,
  TextEdit,
} from "../../../../../packages/extension-api/devhub";
import { isWhole } from "../../model/wholeNumber";

export type { BufferId } from "../../model/editorIds";
export type { CursorPlace, CursorPlaces };

/**
 * A position, a range and an edit are the ones an extension names too
 * (`@devhub/api`), declared there.
 */
export type { Pos, Range, TextEdit };

/** curswant: a horizontal visual x in pixels (`View.xOf`), or `"eol"` after `$`. */
export type WantX = number | "eol";

/**
 * One cursor of the engine: its place, and curswant.
 *
 * curswant is the engine's alone: a buffer keeps no curswant, so the cursors a
 * buffer gives back (undo, redo) are `CursorPlace`s, and the engine sets
 * their `wantX` again from where they land.
 */
export interface Cursor extends CursorPlace {
  readonly wantX: WantX;
}

/** The engine's cursors: a `CursorPlaces` whose cursors carry curswant. */
export type CursorSet = CursorPlaces<Cursor>;

/** The primary cursor of a set. */
export function primaryOf<C extends CursorPlace>(set: CursorPlaces<C>): C {
  return set.cursors[set.primary];
}

/** The cursors, the primary's first. */
export function primaryFirst<C extends CursorPlace>(
  set: CursorPlaces<C>,
): readonly C[] {
  return [primaryOf(set), ...set.cursors.filter((_, i) => i !== set.primary)];
}

export const VISUAL_MODES = ["visual", "visualLine", "visualBlock"] as const;
export type VisualMode = (typeof VISUAL_MODES)[number];

export function isVisual(mode: Mode): mode is VisualMode {
  return VISUAL_MODES.some((one) => one === mode);
}

/** The modes text is typed in. */
export const TYPING_MODES = ["insert", "replace"] as const;
export type TypingMode = (typeof TYPING_MODES)[number];

export function isTyping(mode: string): mode is TypingMode {
  return isOneOf(TYPING_MODES, mode);
}

export type Mode = "normal" | TypingMode | VisualMode;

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

/** A position as a key of a set or a map. */
export function posKey(p: Pos): string {
  return `${String(p.lineNumber)}:${String(p.column)}`;
}

/** Negative when `a` is before `b`, zero when equal, positive after. */
export function comparePos(a: Pos, b: Pos): number {
  return a.lineNumber === b.lineNumber
    ? a.column - b.column
    : a.lineNumber - b.lineNumber;
}

/** Whether `at` is between the two, neither of them itself. */
export function strictlyBetween(at: Pos, start: Pos, end: Pos): boolean {
  return comparePos(start, at) < 0 && comparePos(at, end) < 0;
}

/** Whether `index` is one of `count`. */
export const isIndexOf = (index: number, count: number): boolean =>
  isWhole(index, 0) && index < count;

/** Whether a motion that stops on a character takes it. */
export type Charwise = "inclusive" | "exclusive";

/** The text from `start` to `end`, both graphemes in it, as a visual selection covers it. */
export interface Covered {
  readonly start: Pos;
  readonly end: Pos;
}

/** What the mouse selects by; `line`: a triple-click's, Vim's mouse makes it visual line mode. */
export type MouseUnit = "char" | "line";

/** The type of a motion that stops on a character: takes it, or not. */
export const charwise = (inclusive: boolean): Charwise =>
  inclusive ? "inclusive" : "exclusive";

/** Whether a motion takes the text it goes over: an operator waits, or a selection is held. */
export const takesText = (ctx: {
  readonly operator?: unknown;
  readonly mode: Mode;
}): boolean => ctx.operator !== undefined || isVisual(ctx.mode);

/** A change of mode. */
export interface ModeChange {
  readonly from: Mode;
  readonly to: Mode;
}

/** Whether a change of mode leaves insert mode. */
export const leavesInsert = (change: ModeChange): boolean =>
  change.from === "insert" && change.to !== "insert";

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

export { rangeEnd, rangeStart };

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

/** Whether the two share text: one that ends where the other starts shares none. */
export function rangesOverlap(a: Range, b: Range): boolean {
  return (
    comparePos(rangeStart(b), rangeEnd(a)) < 0 &&
    comparePos(rangeStart(a), rangeEnd(b)) < 0
  );
}
