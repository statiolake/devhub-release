/**
 * Marks (`:help mark-motions`, `docs/editor.md` "Marks, jumps, macros"): `m`
 * sets a lowercase mark (per buffer) or an uppercase file mark, and the
 * hooks keep the special marks: `'` (where the last jump came from), `[` `]`
 * (the last change), `.` (the last change's last character), `^` (where
 * insert mode stopped), `<` `>` (the last visual selection).
 *
 * Marks follow edits (`mapPos`). A lowercase mark on a line a change
 * deleted goes with the line; the special marks only move.
 *
 * The jumps are `motions/mark.ts`'s. The state is kept here, for them and for
 * `gi` (`actions/insertEntry.ts`).
 */

import { spanHas, type LineSpan } from "../lineSpans";
import { KEPT_MARKS, MARKS } from "../marks";
import type { CommandContext, HookContext, TypedRange } from "../context";
import {
  clampPos,
  mapPos,
  rangesAfter,
  inOrder,
  type Gravity,
} from "../cursors";
import { type BufferPlace, changeList } from "../jumps";
import { defineAction, defineHook, defineState } from "../registry";
import { lastCovered, startOf } from "../targets";
import { lineEnd, type Lines } from "../buffer";
import {
  primaryOf,
  isTyping,
  isVisual,
  type Pos,
  type Range,
  type TextEdit,
  comparePos,
  isEmptyRange,
  order,
  rangeEnd,
  rangeStart,
} from "../types";

/** Marks of one buffer by name: `a`-`z`, and the special marks `' [ ] . ^ < >`. */
export const marks = defineState<ReadonlyMap<string, Pos>>({
  id: "marks.buffer",
  scope: "buffer",
  init: () => new Map(),
});

/** The uppercase marks, by letter: each in a buffer that need not be the current one. */
export const fileMarks = defineState<ReadonlyMap<string, BufferPlace>>({
  id: "marks.file",
  scope: "engine",
  init: () => new Map(),
});

const LOWER = /^[a-z]$/u;
const UPPER = /^[A-Z]$/u;

/** The name a mark char is stored under (`` ` `` is `'`), or `undefined` for a char that is no mark. */
export function markName(char: string): string | undefined {
  if (char === "`") return "'";
  return MARKS.includes(char) ? char : undefined;
}

export function isFileMark(name: string): boolean {
  return UPPER.test(name);
}

/** The mark `char` set at `pos` of the buffer (`m`, `:mark`): false for a char no command may set. */
export function putMark(
  ctx: Pick<CommandContext, "buffer" | "get" | "set">,
  char: string,
  pos: Pos,
): boolean {
  const name = markName(char);
  if (name === undefined) return false;
  if (isFileMark(name)) {
    const mark = { buffer: ctx.buffer.id, pos };
    ctx.set(fileMarks, new Map(ctx.get(fileMarks)).set(name, mark));
    return true;
  }
  if (KEPT_MARKS.has(name)) return false;
  ctx.set(marks, withMark(ctx.get(marks), name, pos));
  return true;
}

/** Where the mark `name` (`markName`) is, and in which buffer; `'` not set yet is the first line. */
export function markAt(
  ctx: Pick<CommandContext, "buffer" | "get">,
  name: string,
): BufferPlace | undefined {
  if (isFileMark(name)) return ctx.get(fileMarks).get(name);
  const pos =
    (name === "."
      ? ctx.get(changeList).entries.at(-1)
      : ctx.get(marks).get(name)) ??
    (name === "'" ? { lineNumber: 1, column: 1 } : undefined);
  return pos && { buffer: ctx.buffer.id, pos };
}

function withMark(
  map: ReadonlyMap<string, Pos>,
  name: string,
  pos: Pos,
): ReadonlyMap<string, Pos> {
  return new Map(map).set(name, pos);
}

export const setMark = defineAction({
  id: "setMark",
  title: "マークを付ける",
  english: "Set Mark",
  keys: ["m"],
  modes: ["normal", "visual"],
  chars: 1,
  run(ctx) {
    const { head } = primaryOf(ctx.cursors);
    if (!putMark(ctx, ctx.chars[0], head)) ctx.fail();
  },
});

// ---- the hooks ------------------------------------------------------------------

/** The whole lines a change deleted: what was on them (a mark) goes. */
export function deletedLines(edit: TextEdit): LineSpan | undefined {
  const { range, text } = edit;
  if (
    text === "" &&
    range.startColumn === 1 &&
    range.endColumn === 1 &&
    range.endLineNumber > range.startLineNumber
  )
    return { start: range.startLineNumber, end: range.endLineNumber - 1 };
  return undefined;
}

function mapMark(
  pos: Pos,
  edits: readonly TextEdit[],
  deletable: boolean,
  gravity: Gravity = "right",
): Pos | undefined {
  if (deletable) {
    for (const edit of edits) {
      const gone = deletedLines(edit);
      if (gone && spanHas(gone, pos.lineNumber)) return undefined;
    }
  }
  const mapped = mapPos(pos, edits, gravity);
  return mapped.deleted && deletable ? undefined : mapped.pos;
}

/** Whether an edit puts whole lines in below the line it is at the end of. */
const opensBelow = ({ range, text }: TextEdit): boolean =>
  text.startsWith("\n") && isEmptyRange(range) && range.startColumn > 1;

/** Where the text an edit put in starts: lines put below a line are not its line end. */
export function ownStart(edit: TextEdit, after: Range): Pos {
  return opensBelow(edit)
    ? { lineNumber: after.startLineNumber + 1, column: 1 }
    : rangeStart(after);
}

const first = (places: readonly Pos[]): Pos =>
  places.reduce((a, b) => order(a, b)[0]);
const last = (places: readonly Pos[]): Pos =>
  places.reduce((a, b) => order(a, b)[1]);

/** Marks follow edits; the change sets `[` and `]`. */
export const followEdits = defineHook({
  id: "marks.followEdits",
  on: "bufferChange",
  run(ctx: HookContext, event) {
    const edits = event.changes;
    const next = new Map<string, Pos>();
    for (const [name, pos] of ctx.get(marks)) {
      // `[` stays before text typed at it
      const mapped = mapMark(
        pos,
        edits,
        LOWER.test(name),
        name === "[" ? "left" : "right",
      );
      if (mapped) next.set(name, mapped);
    }
    // where the changes' new text is now, in order
    const sorted = inOrder(edits);
    const after = rangesAfter(sorted);
    if (after.length > 0) {
      const starts = after.map((r, i) => ownStart(sorted[i], r));
      const ends = after.map((r, i) =>
        lastCharacter(ctx.buffer, starts[i], rangeEnd(r)),
      );
      // Typing in insert mode is many changes: `[` stays where the insert
      // began, and `]` is where typing goes on, after the last character.
      const typing = isTyping(ctx.mode);
      if (!typing || !next.has("[")) next.set("[", first(starts));
      next.set("]", last(typing ? after.map(rangeEnd) : ends));
    }
    ctx.set(marks, next);

    const files = new Map<string, BufferPlace>();
    for (const [name, mark] of ctx.get(fileMarks)) {
      if (mark.buffer !== ctx.buffer.id) {
        files.set(name, mark);
        continue;
      }
      const mapped = mapMark(mark.pos, edits, true);
      if (mapped) files.set(name, { buffer: mark.buffer, pos: mapped });
    }
    ctx.set(fileMarks, files);
  },
});

/**
 * `'[` and `']` of a command that says itself what it was about
 * (`ChangeContext.markChanged`, `:help '[`): the first and the last
 * character of `targets`, as they are after it.
 */
export function setChangeMarks(
  ctx: Pick<CommandContext, "buffer" | "get" | "set">,
  targets: readonly TypedRange[],
): void {
  if (targets.length === 0) return;
  const endOf = (t: TypedRange): Pos => {
    if (t.type === "line") return endOfLine(ctx.buffer, t.lines.end);
    const range = t.type === "char" ? t.range : t.ranges[t.ranges.length - 1];
    return lastCharacter(ctx.buffer, rangeStart(range), rangeEnd(range));
  };
  const starts = targets.map(startOf);
  const ends = targets.map(endOf);
  const next = new Map(ctx.get(marks));
  next.set("[", first(starts));
  next.set("]", last(ends));
  ctx.set(marks, next);
}

/** The last character of line `lineNumber`. */
const endOfLine = (lines: Lines, lineNumber: number): Pos =>
  clampPos(lines, lineEnd(lines, lineNumber), "normal");

/** The last character of the text `start`..`end`: on its line's text, where `lastCovered` may be a line end. */
export function lastCharacter(lines: Lines, start: Pos, end: Pos): Pos {
  if (comparePos(end, start) <= 0) return start;
  return clampPos(lines, lastCovered(lines, start, end), "normal");
}

/** A jump records where it came from as `'`. */
export const recordJump = defineHook({
  id: "marks.recordJump",
  on: "jump",
  run(ctx, event) {
    ctx.set(marks, withMark(ctx.get(marks), "'", event.from));
  },
});

/** `[` is where the text an insert types starts, or the line it opened. */
export const recordInsert = defineHook({
  id: "marks.recordInsert",
  on: "insertStart",
  run(ctx, { opened }) {
    const { head } = primaryOf(ctx.cursors);
    const from = opened ? { ...head, column: 1 } : head;
    ctx.set(marks, withMark(ctx.get(marks), "[", from));
  },
});

/** `^` is where insert mode stopped; `<` `>` are the visual selection that ended. */
export const recordMode = defineHook({
  id: "marks.recordMode",
  on: "mode",
  run(ctx, event) {
    const primary = primaryOf(ctx.cursors);
    if (isTyping(event.from) && event.to === "normal") {
      ctx.set(marks, withMark(ctx.get(marks), "^", primary.head));
    }
    if (isVisual(event.from) && !isVisual(event.to)) {
      const [from, to] = order(primary.anchor, primary.head);
      // the cursors are not clamped yet when the mode changes
      let start = clampPos(ctx.buffer, from, "visual");
      let end = clampPos(ctx.buffer, to, "visual");
      if (event.from === "visualLine") {
        start = { lineNumber: start.lineNumber, column: 1 };
        end = endOfLine(ctx.buffer, end.lineNumber);
      }
      ctx.set(marks, withMark(withMark(ctx.get(marks), "<", start), ">", end));
    }
  },
});
