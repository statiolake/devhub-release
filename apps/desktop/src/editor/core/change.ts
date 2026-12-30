/**
 * One command's change (`docs/editor.md` "Undo, change grouping and `.`"): the
 * edits it makes at every cursor, and the cursors after them.
 */

import type { View } from "./view";
import { type TextBuffer, checkRange, lineWithin } from "./buffer";
import type {
  AfterEdits,
  ChangedText,
  MovedLines,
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
  wholeLinesOf,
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
  readonly atX: readonly AtX[];
  /** Whether a batch was pushed (the text changed or empty inserts were given). */
  readonly edited: boolean;
}

const cursorOn = (at: Pos): Cursor => ({
  head: at,
  anchor: at,
  wantX: UNRESOLVED,
});

export class Change {
  readonly edits: TextEdit[] = [];
  private readonly placed = new Map<number, Placement>();
  /** The edits of whole lines, by index. */
  private readonly lines = new Map<number, LinesPut>();
  private moved: MovedLines | undefined;
  private changed: ((after: AfterEdits) => readonly TypedRange[]) | undefined;
  private whole: { places: readonly Placement[]; primary: number } | undefined;

  constructor(
    private readonly buffer: TextBuffer,
    private readonly before: CursorSet,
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
    if (this.cursorsPlaced) throw new Error("change: cursors placed twice");
    this.whole = { places, primary };
  }

  carryMarks(what: MovedLines): void {
    this.moved = what;
  }

  movedLines(): ReturnType<MovedLines> {
    return this.moved?.(this.after()) ?? [];
  }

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
        return type === "line" ? wholeLinesOf(from, to) : charRange(from, to);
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
      if (put.count > 0)
        return { type: "line", lines: after.linesOf({ index }) };
      const at = { lineNumber: range.startLineNumber, column: 1 };
      return charRange(at, at);
    });
  }

  private get cursorsPlaced(): boolean {
    return this.placed.size > 0 || this.whole !== undefined;
  }

  get touched(): boolean {
    return this.edits.length > 0 || this.cursorsPlaced;
  }

  /** `mode`: the one the command leaves the editor in. */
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
   * start (`selectionStart`). What an insert's command typed before its edits
   * (Enter) may have taken the text from under a cursor: it is then as near as
   * it can be.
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
            return cursorOn(at);
          }),
          primary: this.before.primary,
        },
        "insert",
      ),
    );
  }

  private after(): AfterEdits {
    const edits = this.edits;
    const sorted = sortEdits(edits);
    const ranges = rangesAfter(sorted.map((s) => s.edit));
    const where = new Map<number, Range>();
    sorted.forEach((s, i) => where.set(s.index, ranges[i]));
    const rangeOf = (ref: EditRef): Range => {
      const r = where.get(ref.index);
      if (!r) throw new Error(`change: no edit ${String(ref.index)}`);
      return r;
    };
    return {
      buffer: this.buffer,
      rangeOf,
      linesOf: (ref) => {
        const { startLineNumber, endLineNumber } = rangeOf(ref);
        const put = this.lines.get(ref.index);
        if (!put) return { start: startLineNumber, end: endLineNumber };
        if (put.count === 0)
          return { start: startLineNumber, end: startLineNumber };
        const start = startLineNumber + put.first;
        return { start, end: start + put.count - 1 };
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
        return cursorOn(head);
      }
      if ("head" in place) {
        return {
          head: place.head,
          anchor: place.anchor,
          wantX: place.wantX ?? UNRESOLVED,
        };
      }
      return cursorOn(place);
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

export function wantedX(wantX: WantX): number {
  return wantX === "eol" ? Number.POSITIVE_INFINITY : wantX;
}

export function positionAtWantX(
  view: Pick<View, "modelToView" | "positionAtX">,
  lineNumber: number,
  x: WantX,
): Pos {
  const viewLine = view.modelToView({ lineNumber, column: 1 }).viewLine;
  return view.positionAtX(viewLine, wantedX(x));
}

export function toStartOf(ref: EditRef) {
  return (after: AfterEdits): Pos => rangeStart(after.rangeOf(ref));
}

export function toEndOf(ref: EditRef) {
  return (after: AfterEdits): Pos => rangeEnd(after.rangeOf(ref));
}

export function toLineOf(ref: EditRef, below = 0) {
  return (after: AfterEdits): Pos =>
    firstNonBlankOf(after.buffer, after.linesOf(ref).start + below);
}

export function toLastLineOf(ref: EditRef) {
  return (after: AfterEdits): Pos =>
    firstNonBlankOf(after.buffer, after.linesOf(ref).end);
}
