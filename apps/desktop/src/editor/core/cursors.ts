/** The cursor set (`docs/editor.md` "Cursors", "Multiple cursors"). */

import { clamp } from "../../model/clamp";
import { linesOf, lineWithin, type Lines } from "./buffer";
import {
  type Covered,
  comparePos,
  posEquals,
  strictlyBetween,
  order,
  isVisual,
  rangeEnd,
  rangeStart,
  type Cursor,
  type CursorSet,
  type Mode,
  type Pos,
  type Range,
  type TextEdit,
  range,
  type CursorPlace,
  type CursorPlaces,
} from "./types";
import { graphemeStart, lastGraphemeStart } from "./text";

// ---- normalise ---------------------------------------------------------------

function span(cursor: Cursor): Covered {
  const [start, end] = order(cursor.anchor, cursor.head);
  return { start, end };
}

/**
 * Whether `a`, which starts no later than `b`, covers text `b` covers too
 * (`docs/editor.md` "Cursors").
 */
function overlaps(
  a: Pick<Covered, "end">,
  b: Pick<Covered, "start">,
  mode: Mode,
): boolean {
  return mode === "visualLine"
    ? b.start.lineNumber <= a.end.lineNumber
    : comparePos(b.start, a.end) <= 0;
}

export function normalise(set: CursorSet, mode: Mode): CursorSet {
  if (set.cursors.length === 0)
    throw new Error("normalise: a cursor set with no cursor");
  if (set.primary < 0 || set.primary >= set.cursors.length) {
    throw new Error(
      `normalise: the primary ${String(set.primary)} is not one of ${String(set.cursors.length)}`,
    );
  }
  const order = set.cursors
    .map((cursor, index) => ({ cursor, index, ...span(cursor) }))
    .sort(
      (a, b) =>
        comparePos(a.start, b.start) ||
        comparePos(a.end, b.end) ||
        a.index - b.index,
    );
  const groups: (typeof order)[] = [];
  let end: Pos | undefined;
  for (const item of order) {
    const last = groups[groups.length - 1];
    if (last && end && overlaps({ end }, item, mode)) {
      last.push(item);
      if (comparePos(item.end, end) > 0) end = item.end;
    } else {
      groups.push([item]);
      end = item.end;
    }
  }
  let primary = 0;
  const cursors = groups.map((group, g) => {
    const lead = group.find((item) => item.index === set.primary) ?? group[0];
    if (lead.index === set.primary) primary = g;
    if (group.length === 1) return lead.cursor;
    const start = group[0].start;
    const last = group.reduce(
      (e, item) => (comparePos(item.end, e) > 0 ? item.end : e),
      start,
    );
    const forward = comparePos(lead.cursor.anchor, lead.cursor.head) <= 0;
    return {
      head: forward ? last : start,
      anchor: forward ? start : last,
      wantX: lead.cursor.wantX,
    };
  });
  return { cursors, primary };
}

/**
 * The columns of its line a key may take text from around cursor `index`: from
 * the cursor before it to the one after it.
 */
export function roomAt(
  lines: Lines,
  { cursors }: CursorSet,
  index: number,
): { readonly start: number; readonly end: number } {
  const { lineNumber } = cursors[index].head;
  const beside = (at: number) => {
    const head = cursors.at(at)?.head;
    return head?.lineNumber === lineNumber ? head.column : undefined;
  };
  return {
    start: (index > 0 ? beside(index - 1) : undefined) ?? 1,
    end:
      (index + 1 < cursors.length ? beside(index + 1) : undefined) ??
      lines.getLineContent(lineNumber).length + 1,
  };
}

/** Places in the order of their heads, those of one head one; the first of `all` is the primary. */
export function placesInOrder(all: readonly CursorPlace[]): CursorPlaces {
  const primary = all[0];
  const cursors: CursorPlace[] = [];
  for (const c of [...all].sort((a, b) => comparePos(a.head, b.head))) {
    const last = cursors.at(-1);
    if (last === undefined || !posEquals(last.head, c.head)) cursors.push(c);
    else if (c === primary) cursors[cursors.length - 1] = c;
  }
  return { cursors, primary: cursors.indexOf(primary) };
}

// ---- clampSet: the caret rule -----------------------------------------------------

/**
 * A position on `lines` by the caret rule of `mode` (`docs/editor.md` "Text and
 * positions").
 */
export function clampPos(lines: Lines, p: Pos, mode: Mode): Pos {
  if (!Number.isInteger(p.lineNumber) || !Number.isInteger(p.column)) {
    throw new Error(
      `clamp: ${String(p.lineNumber)}:${String(p.column)} is not a position`,
    );
  }
  const lineNumber = lineWithin(lines, p.lineNumber);
  const text = lines.getLineContent(lineNumber);
  const last = mode === "normal" ? lastGraphemeStart(text) : text.length;
  const index = clamp(p.column - 1, 0, last);
  return { lineNumber, column: graphemeStart(text, index) + 1 };
}

export function clampCursor(lines: Lines, cursor: Cursor, mode: Mode): Cursor {
  const head = clampPos(lines, cursor.head, mode);
  return {
    head,
    anchor: isVisual(mode) ? clampPos(lines, cursor.anchor, mode) : head,
    wantX: cursor.wantX,
  };
}

export const movedTo = (
  cursor: CursorPlace,
  head: Pos,
  mode: Mode,
): CursorPlace => ({ head, anchor: isVisual(mode) ? cursor.anchor : head });

export function clampSet(lines: Lines, set: CursorSet, mode: Mode): CursorSet {
  return normalise(
    {
      cursors: set.cursors.map((cursor) => clampCursor(lines, cursor, mode)),
      primary: set.primary,
    },
    mode,
  );
}

// ---- mapping through edits ---------------------------------------------------

/** Monaco's `Range.compareRangesUsingEnds`. */
export function compareRangesUsingEnds(a: Range, b: Range): number {
  return (
    comparePos(rangeEnd(a), rangeEnd(b)) ||
    comparePos(rangeStart(a), rangeStart(b))
  );
}

/** The first two next to each other of `sorted` (by their ends, or their starts) that overlap: touching is not. */
export function overlapIn(
  sorted: readonly Range[],
): readonly [Range, Range] | undefined {
  for (let at = 1; at < sorted.length; at += 1) {
    const [before, after] = [sorted[at - 1], sorted[at]];
    if (comparePos(rangeStart(after), rangeEnd(before)) < 0)
      return [before, after];
  }
  return undefined;
}

/** Monaco's edit order: by end, then start, then as given. */
export function sortEdits(
  edits: readonly TextEdit[],
): { readonly edit: TextEdit; readonly index: number }[] {
  return edits
    .map((edit, index) => ({ edit, index }))
    .sort(
      (a, b) =>
        compareRangesUsingEnds(a.edit.range, b.edit.range) || a.index - b.index,
    );
}

export function inOrder(edits: readonly TextEdit[]): TextEdit[] {
  return sortEdits(edits).map(({ edit }) => edit);
}

export function endOfText(text: string, start: Pos): Pos {
  const lines = linesOf(text);
  const last = lines[lines.length - 1].length;
  return lines.length === 1
    ? { lineNumber: start.lineNumber, column: start.column + last }
    : { lineNumber: start.lineNumber + lines.length - 1, column: last + 1 };
}

/**
 * Where each edit's new text is once the batch is applied (Monaco's
 * `_getInverseEditRanges`). `sorted` is a batch in Monaco's order, every
 * range in the coordinates before it, none overlapping.
 */
export function rangesAfter(sorted: readonly TextEdit[]): Range[] {
  const result: Range[] = [];
  let previous: Range | undefined;
  let previousEnd: Pos = { lineNumber: 0, column: 0 };
  for (const { range: was, text } of sorted) {
    let start: Pos;
    if (!previous) start = rangeStart(was);
    else if (previous.endLineNumber === was.startLineNumber) {
      start = {
        lineNumber: previousEnd.lineNumber,
        column: previousEnd.column + (was.startColumn - previous.endColumn),
      };
    } else {
      start = {
        lineNumber:
          previousEnd.lineNumber +
          (was.startLineNumber - previous.endLineNumber),
        column: was.startColumn,
      };
    }
    const end = endOfText(text, start);
    result.push(range(start, end));
    previousEnd = end;
    previous = was;
  }
  return result;
}

export type Gravity = "left" | "right";

export interface Mapped {
  readonly pos: Pos;
  readonly deleted: boolean;
}

/** Where `p` (before the batch) is after `edits` (`docs/editor.md` "Cursors"). */
export function mapPos(
  p: Pos,
  edits: readonly TextEdit[],
  gravity: Gravity = "right",
): Mapped {
  const sorted = inOrder(edits);
  const after = rangesAfter(sorted);
  let last = -1;
  for (let i = 0; i < sorted.length; i++) {
    const start = rangeStart(sorted[i].range);
    const end = rangeEnd(sorted[i].range);
    if (strictlyBetween(p, start, end)) {
      return { pos: rangeStart(after[i]), deleted: true };
    }
    const empty = posEquals(start, end);
    const before =
      comparePos(end, p) < 0 ||
      (posEquals(end, p) && (!empty || gravity === "right"));
    if (before) last = i;
  }
  if (last < 0) return { pos: p, deleted: false };
  const end = rangeEnd(sorted[last].range);
  const moved = rangeEnd(after[last]);
  return {
    pos:
      p.lineNumber === end.lineNumber
        ? {
            lineNumber: moved.lineNumber,
            column: moved.column + (p.column - end.column),
          }
        : {
            lineNumber: p.lineNumber + (moved.lineNumber - end.lineNumber),
            column: p.column,
          },
    deleted: false,
  };
}

export function mapThroughEdits(
  set: CursorSet,
  edits: readonly TextEdit[],
  gravity: Gravity = "right",
): CursorSet {
  return {
    cursors: set.cursors.map((cursor) => ({
      head: mapPos(cursor.head, edits, gravity).pos,
      anchor: mapPos(cursor.anchor, edits, gravity).pos,
      wantX: cursor.wantX,
    })),
    primary: set.primary,
  };
}

// ---- the per-cursor runner ---------------------------------------------------

export interface PerCursor<R> {
  readonly results: readonly (R | undefined)[];
  readonly failedEverywhere: boolean;
}

export function forEachCursor<R>(
  set: CursorSet,
  run: (cursor: Cursor, index: number) => R | undefined,
): PerCursor<R> {
  const results = set.cursors.map((cursor, index) => run(cursor, index));
  return { results, failedEverywhere: results.every((r) => r === undefined) };
}

/** The set is not normalised (moved cursors may meet): `clampSet` it after. */
export function moveCursors(
  set: CursorSet,
  move: (cursor: Cursor, index: number) => Cursor | undefined,
): { readonly set: CursorSet; readonly failedEverywhere: boolean } {
  const { results, failedEverywhere } = forEachCursor(set, move);
  return {
    set: {
      cursors: results.map((moved, i) => moved ?? set.cursors[i]),
      primary: set.primary,
    },
    failedEverywhere,
  };
}
