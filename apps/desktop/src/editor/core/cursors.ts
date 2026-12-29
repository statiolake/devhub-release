/**
 * The cursor set (`docs/editor.md` "Cursors", "Multiple cursors").
 *
 * - `normalise`: sorted by head, cursors that cover the same text merged,
 *   the primary kept.
 * - `clampSet`: the caret rule, after every command and every place the view
 *   reports.
 * - `mapPos` / `mapThroughEdits`: where a position, a cursor, a mark or a
 *   jump is after a batch of edits.
 * - `forEachCursor` / `moveCursors`: run something at every cursor; one that
 *   fails at a cursor leaves that cursor, and the result says whether it
 *   failed at all of them (only then does a command fail).
 */

import { clamp } from "../../model/clamp";
import { linesOf, lineWithin, type Lines } from "./buffer";
import {
  type Covered,
  comparePos,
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
} from "./types";
import { graphemeStart, lastGraphemeStart } from "./text";

// ---- normalise ---------------------------------------------------------------

/** The first and last position a cursor covers (its anchor and head, in order). */
function span(cursor: Cursor): Covered {
  const [start, end] = order(cursor.anchor, cursor.head);
  return { start, end };
}

/**
 * Whether `a`, which starts no later than `b`, covers text `b` covers too.
 * A cursor covers its grapheme (inclusive, as Vim's selections are), so two
 * cursors overlap when the second starts at or before the first's end; in
 * `visualLine` mode they cover whole lines.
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

/**
 * The set sorted by head, with cursors that cover the same text merged: equal
 * heads outside visual mode, overlapping selections in it.
 *
 * A merged cursor covers what its cursors covered together. Its curswant and
 * its direction (the head at the start or at the end) are those of the
 * primary when the primary is one of them, otherwise of the first. The
 * primary is the cursor the primary was merged into.
 */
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

// ---- clampSet: the caret rule -----------------------------------------------------

/**
 * A position on `lines` by the caret rule of `mode`: on the start of a
 * grapheme; outside insert, replace and visual mode never past the line's
 * last grapheme (except on an empty line); in visual mode at most on the line
 * end (`v$`); in insert and replace mode anywhere up to the line end.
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

/** A cursor whose ends are both places of `mode`: outside visual mode the head is its anchor. */
export function clampCursor(lines: Lines, cursor: Cursor, mode: Mode): Cursor {
  const head = clampPos(lines, cursor.head, mode);
  return {
    head,
    anchor: isVisual(mode) ? clampPos(lines, cursor.anchor, mode) : head,
    wantX: cursor.wantX,
  };
}

/**
 * Every cursor by the caret rule (`clampPos`), with no selection outside
 * visual mode, and the set normalised.
 */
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

/** The edits themselves in that order, as `rangesAfter` takes them. */
export function inOrder(edits: readonly TextEdit[]): TextEdit[] {
  return sortEdits(edits).map(({ edit }) => edit);
}

/** Where `text` put at `start` ends. */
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

/**
 * Which side of text inserted exactly at a position the position ends up
 * on: `"left"` stays before it, `"right"` moves after it (Neovim's extmark
 * gravity; the default).
 */
export type Gravity = "left" | "right";

export interface Mapped {
  readonly pos: Pos;
  /** The position was inside text the batch replaced; it is now where the new text starts. */
  readonly deleted: boolean;
}

/**
 * Where `p` (before the batch) is after `edits` (a batch as
 * `TextBuffer.pushEditOperations` takes it). Edits after `p` leave it; edits
 * before it move it by what they inserted and removed; inside a replaced
 * range it goes to the start of the new text.
 */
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
    const empty = comparePos(start, end) === 0;
    const before =
      comparePos(end, p) < 0 ||
      (comparePos(end, p) === 0 && (!empty || gravity === "right"));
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

/**
 * Every cursor's head and anchor through `edits`, curswant kept. The result
 * is not normalised: cursors the batch brought together are merged by
 * `normalise` (or `clampSet`) after.
 */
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
  /** One entry per cursor, in cursor order: `undefined` where it failed. */
  readonly results: readonly (R | undefined)[];
  /** It failed at every cursor: the command fails (a macro stops, no `.` record). */
  readonly failedEverywhere: boolean;
}

/**
 * Run `run` at every cursor, in cursor order. `undefined` is a failure at
 * that cursor (`fx` with no `x` on its line); a throw is a bug and goes on
 * up.
 */
export function forEachCursor<R>(
  set: CursorSet,
  run: (cursor: Cursor, index: number) => R | undefined,
): PerCursor<R> {
  const results = set.cursors.map((cursor, index) => run(cursor, index));
  return { results, failedEverywhere: results.every((r) => r === undefined) };
}

/**
 * Move every cursor with `move`; a cursor where it fails stays where it is.
 * The set is not normalised (moved cursors may meet): `clampSet` it after.
 */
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
