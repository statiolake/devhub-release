/**
 * The core's vocabulary (`docs/editor.md` "The core model").
 *
 * A position is between two code units; `column` 1 is before the first
 * character and `getLineMaxColumn(line)` after the last.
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

export interface Cursor extends CursorPlace {
  readonly wantX: WantX;
}

export type CursorSet = CursorPlaces<Cursor>;

export const selects = ({ head, anchor }: CursorPlace): boolean =>
  !posEquals(head, anchor);

export function primaryOf<C extends CursorPlace>(set: CursorPlaces<C>): C {
  return set.cursors[set.primary];
}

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

export const TYPING_MODES = ["insert", "replace"] as const;
export type TypingMode = (typeof TYPING_MODES)[number];

export function isTyping(mode: string): mode is TypingMode {
  return isOneOf(TYPING_MODES, mode);
}

export type Mode = "normal" | TypingMode | VisualMode;

export interface Amount {
  readonly mode: VisualMode;
  /** The lines below its first. */
  readonly lines: number;
  /** Its width in screen cells; of a characterwise one of several lines, the cells up to its end on the last. */
  readonly columns: number;
  /** It went to the line's end, whatever the line (`$`). */
  readonly toEol: boolean;
}

export type { Key };

export interface RegisterValue {
  readonly type: "char" | "line" | "block";
  /** One entry per cursor that produced it; each a list of lines (Vim's internal form). */
  readonly values: readonly (readonly string[])[];
}

// ---- positions -------------------------------------------------------------

export function pos(lineNumber: number, column: number): Pos {
  return { lineNumber, column };
}

export function posKey(p: Pos): string {
  return `${String(p.lineNumber)}:${String(p.column)}`;
}

export function comparePos(a: Pos, b: Pos): number {
  return a.lineNumber === b.lineNumber
    ? a.column - b.column
    : a.lineNumber - b.lineNumber;
}

export function strictlyBetween(at: Pos, start: Pos, end: Pos): boolean {
  return comparePos(start, at) < 0 && comparePos(at, end) < 0;
}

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

export const charwise = (inclusive: boolean): Charwise =>
  inclusive ? "inclusive" : "exclusive";

/** Whether a motion takes the text it goes over. */
export const takesText = (ctx: {
  readonly operator?: unknown;
  readonly mode: Mode;
}): boolean => ctx.operator !== undefined || isVisual(ctx.mode);

export interface ModeChange {
  readonly from: Mode;
  readonly to: Mode;
}

export const leavesInsert = (change: ModeChange): boolean =>
  change.from === "insert" && change.to !== "insert";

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

export function caret(p: Pos): CursorPlace {
  return { head: p, anchor: p };
}

export const turned = ({ head, anchor }: CursorPlace): CursorPlace => ({
  head: anchor,
  anchor: head,
});

export function alone<C extends CursorPlace>(cursor: C): CursorPlaces<C> {
  return { cursors: [cursor], primary: 0 };
}

export function oneCaret(p: Pos): CursorPlaces {
  return alone(caret(p));
}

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
