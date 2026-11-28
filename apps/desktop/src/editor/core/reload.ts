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

import type { Lines, TextBuffer } from "./buffer";
import { mapPos } from "./cursors";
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

/** A text's lines as a buffer holds them: split at every `\n` or `\r\n`. */
export function linesOf(text: string): string[] {
  return text.split(/\r?\n/u);
}

/** The pairs `[i, j]` with `a[i] === b[j]` kept by a shortest edit script, in order; `undefined` past `max` differences. */
function myers(
  a: readonly string[],
  b: readonly string[],
  max: number,
): [number, number][] | undefined {
  const n = a.length;
  const m = b.length;
  const limit = Math.min(n + m, max);
  const offset = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          ? v[offset + k + 1]
          : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m, d);
    }
  }
  return undefined;
}

function backtrack(
  trace: readonly Int32Array[],
  n: number,
  m: number,
  depth: number,
): [number, number][] {
  const pairs: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = depth; d >= 0; d--) {
    // `trace[d]` holds v[-d-1 .. d+1] as it was before round d.
    const at = (k: number) => trace[d][k + d + 1];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : at(prevK);
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      pairs.push([x - 1, y - 1]);
      x--;
      y--;
    }
    x = prevX;
    y = prevY;
  }
  return pairs.reverse();
}

/** What changed from `a` to `b`, as hunks in order. */
export function lineHunks(
  a: readonly string[],
  b: readonly string[],
  max = MAX_DIFF,
): Hunk[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  if (midA.length === 0 && midB.length === 0) return [];
  const pairs = myers(midA, midB, max) ?? [];
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [midA.length, midB.length]]) {
    if (pi > i || pj > j) {
      hunks.push({
        oldStart: head + i,
        oldEnd: head + pi,
        newStart: head + j,
        newEnd: head + pj,
      });
    }
    i = pi + 1;
    j = pj + 1;
  }
  return hunks;
}

/**
 * The edits that make `lines` read `text`, one per hunk, in the
 * coordinates of `lines` (a batch for `pushEditOperations`). A hunk in the
 * middle replaces whole lines from the start of its first line to the
 * start of the line after it; one that reaches the last line starts at the
 * end of the line before it, so nothing outside a hunk is in an edit's
 * range.
 */
export function reloadEdits(lines: Lines, text: string): TextEdit[] {
  const count = lines.getLineCount();
  const a = Array.from({ length: count }, (_, i) =>
    lines.getLineContent(i + 1),
  );
  const b = linesOf(text);
  const end = (line: number) => ({
    lineNumber: line,
    column: a[line - 1].length + 1,
  });
  return lineHunks(a, b).map((h): TextEdit => {
    const added = b.slice(h.newStart, h.newEnd);
    if (h.oldEnd < count) {
      return {
        range: {
          startLineNumber: h.oldStart + 1,
          startColumn: 1,
          endLineNumber: h.oldEnd + 1,
          endColumn: 1,
        },
        text: added.map((line) => `${line}\n`).join(""),
      };
    }
    if (h.oldStart === 0) {
      const last = end(count);
      return {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: last.lineNumber,
          endColumn: last.column,
        },
        text: added.join("\n"),
      };
    }
    // To the last line: from the end of the line before the hunk.
    const from = end(h.oldStart);
    const to = end(count);
    return {
      range: {
        startLineNumber: from.lineNumber,
        startColumn: from.column,
        endLineNumber: to.lineNumber,
        endColumn: to.column,
      },
      text: added.map((line) => `\n${line}`).join(""),
    };
  });
}

/**
 * Reload `buffer` to `text` as one undo step of its own: the edits made,
 * for the caller to carry each window's cursors through (`mapThroughEdits`).
 * `before` is the cursors an undo puts back; a redo puts the primary back
 * where it went. No edits when the text is the same.
 */
export function reload(
  buffer: TextBuffer,
  text: string,
  before: CursorPlaces,
): TextEdit[] {
  const edits = reloadEdits(buffer, text);
  if (edits.length === 0) return edits;
  const primary = before.cursors[before.primary];
  buffer.pushStackElement();
  buffer.pushEditOperations(before, edits, () => {
    const head = mapPos(primary.head, edits).pos;
    return { cursors: [{ head, anchor: head }], primary: 0 };
  });
  buffer.pushStackElement();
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
    const same = cursors.findIndex(
      (o) =>
        o.head.lineNumber === head.lineNumber && o.head.column === head.column,
    );
    if (same >= 0) {
      if (i === places.primary) primary = same;
      return;
    }
    if (i === places.primary) primary = cursors.length;
    cursors.push({ head, anchor });
  });
  return { cursors, primary };
}
