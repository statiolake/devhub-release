/**
 * A file's new text as the least edits to a buffer (`docs/editor.md`
 * "Files on the Workspace's machine", the external-change policy): an
 * unmodified buffer whose file changed on disk is reloaded as a minimal
 * line diff, so cursors, marks and folds outside the changed lines stay
 * where they are, and as one undo step, so `u` shows what changed.
 *
 * The diff is by whole lines: the common head and tail are trimmed, and
 * Myers' O(ND) diff runs on the middle. Past `MAX_DIFF` differences the
 * middle is replaced whole (a file rewritten end to end has nothing to
 * keep).
 */

import { lineChanges } from "../../model/lineDiff";
import { linesOf } from "./buffer";
import { primaryOf, oneCaret, posEquals } from "./types";
import type { Lines, TextBuffer } from "./buffer";
import { mapPos } from "./cursors";
import { linesEdit } from "./targets";
import type { CursorPlaces, TextEdit } from "./types";

/** The most differences Myers looks for before replacing the middle whole. */
export const MAX_DIFF = 2_000;

/** Lines `[oldStart, oldEnd)` become new lines `[newStart, newEnd)`, 0-based. */
export interface Hunk {
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
}

/** What changed from `a` to `b`, as hunks in order. */
export function lineHunks(
  a: readonly string[],
  b: readonly string[],
  max = MAX_DIFF,
): Hunk[] {
  let shift = 0;
  return lineChanges(a, b, max).map(({ start, count, was }) => {
    const newStart = count === 0 ? start : start - 1;
    const oldStart = newStart + shift;
    shift += was.length - count;
    return {
      oldStart,
      oldEnd: oldStart + was.length,
      newStart,
      newEnd: newStart + count,
    };
  });
}

/**
 * The edits that make `lines` read `text`, one per hunk, in the
 * coordinates of `lines` (a batch for `pushEditOperations`): nothing outside
 * a hunk is in an edit's range (`linesEdit`).
 */
export function reloadEdits(lines: Lines, text: string): TextEdit[] {
  const count = lines.getLineCount();
  const a = Array.from({ length: count }, (_, i) =>
    lines.getLineContent(i + 1),
  );
  const b = linesOf(text);
  return lineHunks(a, b).map((h) =>
    linesEdit(lines, h.oldStart + 1, h.oldEnd, b.slice(h.newStart, h.newEnd)),
  );
}

/**
 * Edits made from outside the engines (a reload, a language server's), one
 * undo step of their own: `batches` in order, each at the text the one
 * before it left. `before` is the cursors an undo puts back; a redo puts the
 * primary back where it went. The caller carries each window's cursors
 * through them (`cursorsThrough`).
 */
export function outsideEdit(
  buffer: TextBuffer,
  before: CursorPlaces,
  batches: readonly (readonly TextEdit[])[],
): void {
  let primary = primaryOf(before).head;
  buffer.pushStackElement();
  for (const edits of batches) {
    if (edits.length === 0) continue;
    primary = mapPos(primary, edits).pos;
    const head = primary;
    buffer.pushEditOperations(before, edits, () => oneCaret(head));
  }
  buffer.pushStackElement();
}

/** Reload `buffer` to `text` (`outsideEdit`): the edits made, none when the text is the same. */
export function reload(
  buffer: TextBuffer,
  text: string,
  before: CursorPlaces,
): TextEdit[] {
  const edits = reloadEdits(buffer, text);
  if (edits.length > 0) outsideEdit(buffer, before, [edits]);
  return edits;
}

/**
 * A window's cursors carried through a reload's edits, in normal form: a
 * cursor inside a changed hunk goes to its start, and cursors brought onto
 * one head are one (the primary kept).
 */
export function cursorsThrough(
  places: CursorPlaces,
  edits: readonly TextEdit[],
): CursorPlaces {
  const cursors: CursorPlaces["cursors"][number][] = [];
  let primary = 0;
  places.cursors.forEach((c, i) => {
    const head = mapPos(c.head, edits).pos;
    const anchor = mapPos(c.anchor, edits).pos;
    const same = cursors.findIndex((o) => posEquals(o.head, head));
    if (same >= 0) {
      if (i === places.primary) primary = same;
      return;
    }
    if (i === places.primary) primary = cursors.length;
    cursors.push({ head, anchor });
  });
  return { cursors, primary };
}
