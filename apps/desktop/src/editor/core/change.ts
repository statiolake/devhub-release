/**
 * One command is one change (`docs/editor.md` "Undo, change grouping and
 * `.`"): the edits it makes at every cursor, collected in the coordinates
 * before it, applied as one `pushEditOperations`, and the cursors after it.
 *
 * A cursor is placed (`ChangeContext.placeCursor`) at a position in the
 * coordinates before the change, which is mapped through it; or on a line
 * at a curswant x, resolved through the view once the text is there, or at
 * its first non-blank; or by
 * a function of the text after (`AfterEdits`). A cursor nobody placed is
 * mapped through the edits.
 */

import type { View } from "./view";
import { type TextBuffer, checkRange, lineWithin } from "./buffer";
import type {
  AfterEdits,
  ChangedText,
  EditRef,
  AfterChange,
  Placement,
  TypedRange,
  LinesPut,
} from "./context";
import {
  clampCursor,
  clampPos,
  mapPos,
  normalise,
  rangesAfter,
  sortEdits,
} from "./cursors";
import {
  charRange,
  endOf,
  firstNonBlankOf,
  selectionStart,
  startOf,
} from "./targets";
import {
  type CursorPlaces,
  type CursorSet,
  type Mode,
  type Pos,
  type Range,
  type TextEdit,
  type WantX,
  isVisual,
  placesOf,
  isIndexOf,
  rangeEnd,
  rangeStart,
  type Cursor,
} from "./types";

/** A curswant not known until the view has the text after (resolved by `resolveWantX`). */
export const UNRESOLVED = Number.NaN;

/** A cursor placed on a line at an x, until the view can say which column that is. */
interface AtX {
  readonly index: number;
  readonly x: WantX;
}

export interface Applied {
  /** The cursors after: clamped and normalised; curswant `UNRESOLVED` where it is to be measured. */
  readonly set: CursorSet;
  /** Cursors placed at an x: their column is to be found on their line (`resolve`). */
  readonly atX: readonly AtX[];
  /** Whether a batch was pushed (the text changed or empty inserts were given). */
  readonly edited: boolean;
}

export class Change {
  readonly edits: TextEdit[] = [];
  private readonly placed = new Map<number, Placement>();
  /** The edits of whole lines, by index. */
  private readonly lines = new Map<number, LinesPut>();
  private changed: ((after: AfterEdits) => readonly TypedRange[]) | undefined;
  private whole: { places: readonly Placement[]; primary: number } | undefined;

  constructor(
    private readonly buffer: TextBuffer,
    private readonly before: CursorSet,
    /** The mode the command started in. */
    private readonly modeBefore: Mode,
  ) {}

  edit(range: Range, text: string, lines?: LinesPut): EditRef {
    checkRange(this.buffer, range);
    if (lines) this.lines.set(this.edits.length, lines);
    this.edits.push({ range, text });
    return { index: this.edits.length - 1 };
  }

  placeCursor(index: number, at: Placement): void {
    if (!isIndexOf(index, this.before.cursors.length)) {
      throw new Error(
        `change: cursor ${String(index)} is not one of ${String(this.before.cursors.length)}`,
      );
    }
    if (this.whole) throw new Error("change: placeCursor after placeCursors");
    if (this.placed.has(index))
      throw new Error(`change: cursor ${String(index)} placed twice`);
    this.placed.set(index, at);
  }

  placeCursors(places: readonly Placement[], primary: number): void {
    if (places.length === 0)
      throw new Error("change: placeCursors with no cursor");
    if (!isIndexOf(primary, places.length)) {
      throw new Error(
        `change: the primary ${String(primary)} is not one of ${String(places.length)}`,
      );
    }
    if (this.whole || this.placed.size > 0)
      throw new Error("change: cursors placed twice");
    this.whole = { places, primary };
  }

  /** `ChangeContext.markChanged`. */
  markChanged(what: ChangedText): void {
    if (typeof what === "function") {
      this.changed = what;
      return;
    }
    const spans = what.map((t) => ({
      type: t.type,
      start: startOf(t),
      end: endOf(this.buffer, t),
    }));
    this.changed = (after) =>
      spans.map(({ type, start, end }): TypedRange => {
        const from = after.map(start, "left");
        const to = after.map(end, "right");
        return type === "line"
          ? {
              type: "line",
              lines: { start: from.lineNumber, end: to.lineNumber },
            }
          : charRange(from, to);
      });
  }

  /**
   * What the command was about, as it is once the edits are applied: what
   * `markChanged` said, or what its edits put in when some are of whole
   * lines (where they were, when they are gone); else nothing.
   */
  changedText(): readonly TypedRange[] {
    if (this.changed) return this.changed(this.after());
    if (this.lines.size === 0) return [];
    const after = this.after();
    return this.edits.map((_, index): TypedRange => {
      const range = after.rangeOf({ index });
      const put = this.lines.get(index);
      if (!put) return { type: "char", range };
      const start = range.startLineNumber + put.first;
      if (put.count > 0)
        return { type: "line", lines: { start, end: start + put.count - 1 } };
      const at = { lineNumber: range.startLineNumber, column: 1 };
      return charRange(at, at);
    });
  }

  /** Whether the command made edits or placed cursors. */
  get touched(): boolean {
    return (
      this.edits.length > 0 || this.placed.size > 0 || this.whole !== undefined
    );
  }

  /**
   * Apply the edits as one batch and compute the cursors after, clamped by
   * the caret rule of `mode` (the mode the command leaves the editor in).
   */
  apply(mode: Mode): Applied {
    const edits = this.edits;
    let result: Omit<Applied, "edited"> | undefined;
    const compute = (): CursorPlaces => {
      result = this.cursorsAfter(edits, mode);
      return placesOf(result.set);
    };
    if (edits.length > 0) {
      this.buffer.pushEditOperations(this.undoPlaces(), edits, compute);
    } else {
      compute();
    }
    if (!result)
      throw new Error("change: the cursors after were never computed");
    return { ...result, edited: edits.length > 0 };
  }

  /**
   * Where undo puts the cursors: where they were, and a selection's at its
   * start (`selectionStart`), so that `.` there does the change again. What
   * an insert's command typed before its edits (Enter) may have taken the
   * text from under a cursor: it is then as near as it can be.
   */
  private undoPlaces(): CursorPlaces {
    const mode = this.modeBefore;
    const { tabSize } = this.buffer.getOptions();
    return placesOf(
      normalise(
        {
          cursors: this.before.cursors.map((cursor) => {
            const at = clampPos(
              this.buffer,
              isVisual(mode)
                ? selectionStart(this.buffer, cursor, mode, tabSize)
                : cursor.head,
              "insert",
            );
            return { head: at, anchor: at, wantX: UNRESOLVED };
          }),
          primary: this.before.primary,
        },
        "insert",
      ),
    );
  }

  /** The text after the edits, and where things are in it. */
  private after(): AfterEdits {
    const edits = this.edits;
    const sorted = sortEdits(edits);
    const ranges = rangesAfter(sorted.map((s) => s.edit));
    const where = new Map<number, Range>();
    sorted.forEach((s, i) => where.set(s.index, ranges[i]));
    return {
      buffer: this.buffer,
      rangeOf: (ref) => {
        const r = where.get(ref.index);
        if (!r) throw new Error(`change: no edit ${String(ref.index)}`);
        return r;
      },
      map: (p, gravity) => mapPos(p, edits, gravity).pos,
    };
  }

  private cursorsAfter(
    edits: readonly TextEdit[],
    mode: Mode,
  ): Omit<Applied, "edited"> {
    const after = this.after();
    const atX: AtX[] = [];
    const resolve = (
      placement: Placement | undefined,
      original: Cursor,
      index: number,
    ): Cursor => {
      if (placement === undefined) {
        const head = mapPos(original.head, edits).pos;
        const anchor = mapPos(original.anchor, edits).pos;
        return { head, anchor, wantX: UNRESOLVED };
      }
      const place: AfterChange =
        typeof placement === "function"
          ? placement(after)
          : mapPlace(placement, edits);
      if ("x" in place) {
        const { lineNumber, x } = place;
        if (x !== "nonBlank") {
          atX.push({ index, x });
          const head = { lineNumber, column: 1 };
          return { head, anchor: head, wantX: x };
        }
        const head = firstNonBlankOf(
          this.buffer,
          lineWithin(this.buffer, lineNumber),
        );
        return { head, anchor: head, wantX: UNRESOLVED };
      }
      if ("head" in place) {
        return {
          head: place.head,
          anchor: place.anchor,
          wantX: place.wantX ?? UNRESOLVED,
        };
      }
      return {
        head: place,
        anchor: place,
        wantX: UNRESOLVED,
      };
    };
    let set: CursorSet;
    if (this.whole) {
      const whole = this.whole;
      set = {
        cursors: whole.places.map((p, i) =>
          resolve(p, this.before.cursors[0], i),
        ),
        primary: whole.primary,
      };
    } else {
      set = {
        cursors: this.before.cursors.map((c, i) =>
          resolve(this.placed.get(i), c, i),
        ),
        primary: this.before.primary,
      };
    }
    // Clamp each cursor by the caret rule, then merge: a cursor that is not
    // merged keeps its object, so its at-x placement is found again.
    const xOf = new Map<object, WantX>();
    const cursors = set.cursors.map((c, i) => {
      const cursor = clampCursor(this.buffer, c, mode);
      const placed = atX.find((a) => a.index === i);
      if (placed) xOf.set(cursor, placed.x);
      return cursor;
    });
    const merged = normalise({ cursors, primary: set.primary }, mode);
    return {
      set: merged,
      atX: merged.cursors.flatMap((c, index) => {
        const x = xOf.get(c);
        return x === undefined ? [] : [{ index, x }];
      }),
    };
  }
}

function mapPlace(place: AfterChange, edits: readonly TextEdit[]): AfterChange {
  if ("x" in place) {
    const line = mapPos({ lineNumber: place.lineNumber, column: 1 }, edits).pos;
    return { lineNumber: line.lineNumber, x: place.x };
  }
  if ("head" in place) {
    return {
      head: mapPos(place.head, edits).pos,
      anchor: mapPos(place.anchor, edits).pos,
      wantX: place.wantX,
    };
  }
  return mapPos(place, edits).pos;
}

/** A curswant as an x for `View.positionAtX`: a row's end is as far right as can be. */
export function wantedX(wantX: WantX): number {
  return wantX === "eol" ? Number.POSITIVE_INFINITY : wantX;
}

/** A position's column on its line nearest a curswant x, through the view. */
export function positionAtWantX(
  view: Pick<View, "modelToView" | "positionAtX">,
  lineNumber: number,
  x: WantX,
): Pos {
  const viewLine = view.modelToView({ lineNumber, column: 1 }).viewLine;
  return view.positionAtX(viewLine, wantedX(x));
}

/** The cursor goes to the start of where `ref`'s text is now. */
export function toStartOf(ref: EditRef) {
  return (after: AfterEdits): Pos => rangeStart(after.rangeOf(ref));
}

/** The cursor goes past the end of where `ref`'s text is now. */
export function toEndOf(ref: EditRef) {
  return (after: AfterEdits): Pos => rangeEnd(after.rangeOf(ref));
}

/** The cursor goes to the first non-blank of the line `ref`'s text starts on now, or `below` lines under it. */
export function toLineOf(ref: EditRef, below = 0) {
  return (after: AfterEdits): Pos =>
    firstNonBlankOf(after.buffer, after.rangeOf(ref).startLineNumber + below);
}
