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

import { isTyping, isVisual } from "../types";
import type { CommandContext, HookContext, TypedRange } from "../context";
import {
  clampPos,
  mapPos,
  rangesAfter,
  sortEdits,
  type Gravity,
} from "../cursors";
import { changeList } from "../jumps";
import { defineAction, defineHook, defineState } from "../registry";
import { lastCovered, startOf } from "../targets";
import type { Lines } from "../buffer";
import { lastGraphemeStart } from "../text";
import type { BufferId, Pos, Range, TextEdit } from "../types";
import {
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

/** An uppercase mark: a position in a buffer, which need not be the current one. */
export interface UppercaseMark {
  readonly buffer: BufferId;
  readonly pos: Pos;
}

/** The uppercase marks, by letter. */
export const fileMarks = defineState<ReadonlyMap<string, UppercaseMark>>({
  id: "marks.file",
  scope: "engine",
  init: () => new Map(),
});

const LOWER = /^[a-z]$/u;
const UPPER = /^[A-Z]$/u;
/** The special marks a command may set, by name. */
const SETTABLE = new Set(["'", "[", "]", "<", ">"]);
/** Those only edits and mode changes set; `.` is the change list's newest (`jumps.ts`). */
const KEPT = new Set([".", "^"]);

/** The name a mark char is stored under (`` ` `` is `'`), or `undefined` for a char that is no mark. */
export function markName(char: string): string | undefined {
  if (char === "`") return "'";
  return LOWER.test(char) ||
    UPPER.test(char) ||
    SETTABLE.has(char) ||
    KEPT.has(char)
    ? char
    : undefined;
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
  if (!LOWER.test(name) && !SETTABLE.has(name)) return false;
  ctx.set(marks, withMark(ctx.get(marks), name, pos));
  return true;
}

/** Where the mark `name` (`markName`) is, and in which buffer; `'` not set yet is the first line. */
export function markAt(
  ctx: Pick<CommandContext, "buffer" | "get">,
  name: string,
): UppercaseMark | undefined {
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
  chars: 1,
  run(ctx) {
    const { head } = ctx.cursors.cursors[ctx.cursors.primary];
    if (!putMark(ctx, ctx.chars[0], head)) ctx.fail();
  },
});

// ---- the hooks ------------------------------------------------------------------

/** Whether a change deleted whole lines `startLine`..`endLine - 1`: the lines' marks go. */
function deletedLines(edit: TextEdit): [number, number] | undefined {
  const { range, text } = edit;
  if (
    text === "" &&
    range.startColumn === 1 &&
    range.endColumn === 1 &&
    range.endLineNumber > range.startLineNumber
  )
    return [range.startLineNumber, range.endLineNumber - 1];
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
      if (gone && pos.lineNumber >= gone[0] && pos.lineNumber <= gone[1])
        return undefined;
    }
  }
  const mapped = mapPos(pos, edits, gravity);
  return mapped.deleted && deletable ? undefined : mapped.pos;
}

/** Whether an edit puts whole lines in below the line it is at the end of. */
const opensBelow = ({ range, text }: TextEdit): boolean =>
  text.startsWith("\n") && isEmptyRange(range) && range.startColumn > 1;

/**
 * The lines a command says its edits changed, where they are only a part of
 * each (`:help '[`: `>` changes a line, not its indent). Taken by the edits'
 * hook.
 */
const changedLines = defineState<
  { readonly first: number; readonly last: number } | undefined
>({
  id: "marks.changedLines",
  scope: "buffer",
  init: () => undefined,
});

/** This command's edits, which change no line's number, are of the lines `first`..`last` whole. */
export function changesLines(
  ctx: Pick<CommandContext, "set">,
  first: number,
  last: number,
): void {
  ctx.set(changedLines, { first, last });
}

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
    const edits: TextEdit[] = event.changes.map((c) => ({
      range: c.range,
      text: c.text,
    }));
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
    const sorted = sortEdits(edits).map(({ edit }) => edit);
    const after = rangesAfter(sorted);
    if (after.length > 0) {
      const starts = after.map((r, i) => ownStart(sorted[i], r));
      const ends = after.map((r, i) =>
        lastCharacter(ctx.buffer, starts[i], rangeEnd(r)),
      );
      // typing in insert mode is many changes: `[` stays where the insert began
      const typing = isTyping(ctx.mode);
      if (!typing || !next.has("[")) next.set("[", first(starts));
      next.set("]", last(ends));
      const lines = ctx.get(changedLines);
      if (lines !== undefined) {
        ctx.set(changedLines, undefined);
        next.set("[", { lineNumber: lines.first, column: 1 });
        next.set("]", endOfLine(ctx.buffer, lines.last));
      }
    }
    ctx.set(marks, next);

    const files = new Map<string, UppercaseMark>();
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
 * `'[` and `']` for a command that changes no text but sets them (a yank,
 * `:help '[`): the first and the last character of the targets.
 */
export function setChangeMarks(
  ctx: Pick<CommandContext, "buffer" | "get" | "set">,
  targets: readonly TypedRange[],
): void {
  if (targets.length === 0) return;
  const endOf = (t: TypedRange): Pos => {
    if (t.type === "line") return endOfLine(ctx.buffer, t.endLine);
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
  clampPos(
    lines,
    { lineNumber, column: lines.getLineContent(lineNumber).length + 1 },
    "normal",
  );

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

/** `[` is where the text an insert types starts. */
export const recordInsert = defineHook({
  id: "marks.recordInsert",
  on: "insertStart",
  run(ctx) {
    const { head } = ctx.cursors.cursors[ctx.cursors.primary];
    ctx.set(marks, withMark(ctx.get(marks), "[", head));
  },
});

/** `^` is where insert mode stopped; `<` `>` are the visual selection that ended. */
export const recordMode = defineHook({
  id: "marks.recordMode",
  on: "mode",
  run(ctx, event) {
    const primary = ctx.cursors.cursors[ctx.cursors.primary];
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
        const text = ctx.buffer.getLineContent(end.lineNumber);
        end = {
          lineNumber: end.lineNumber,
          column: lastGraphemeStart(text) + 1,
        };
      }
      ctx.set(marks, withMark(withMark(ctx.get(marks), "<", start), ">", end));
    }
  },
});
