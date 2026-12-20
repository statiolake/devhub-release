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

import type { CommandContext, HookContext, TypedRange } from "../context";
import { clampPos, mapPos, rangesAfter, type Gravity } from "../cursors";
import { defineAction, defineHook, defineState } from "../registry";
import { lastGraphemeStart } from "../text";
import type { BufferId, Pos, TextEdit } from "../types";
import { comparePos, rangeEnd, rangeStart } from "../types";

/** Marks of one buffer by name: `a`-`z`, and the special marks `' [ ] . ^ < >`. */
export const marks = defineState<ReadonlyMap<string, Pos>>({
  id: "marks.buffer",
  scope: "buffer",
  init: () => new Map(),
});

/** An uppercase mark: a position in a buffer, which need not be the current one. */
export interface FileMark {
  readonly buffer: BufferId;
  readonly pos: Pos;
}

/** The uppercase marks, by letter. */
export const fileMarks = defineState<ReadonlyMap<string, FileMark>>({
  id: "marks.file",
  scope: "engine",
  init: () => new Map(),
});

const LOWER = /^[a-z]$/u;
const UPPER = /^[A-Z]$/u;
/** The special marks `m` may set (the rest are set by edits and mode changes). */
const SETTABLE = new Set(["'", "`", "[", "]", "<", ">"]);

/** The name a mark char is stored under (`` ` `` is `'`), or `undefined` for a char that is no mark. */
export function markName(char: string): string | undefined {
  if (char === "`") return "'";
  if (LOWER.test(char) || UPPER.test(char) || "'[].^<>".includes(char))
    return char;
  return undefined;
}

export function isFileMark(name: string): boolean {
  return UPPER.test(name);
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
    const char = ctx.chars[0];
    const name = char === "`" ? "'" : char;
    const head = ctx.cursors.cursors[ctx.cursors.primary].head;
    if (UPPER.test(name)) {
      ctx.set(
        fileMarks,
        new Map(ctx.get(fileMarks)).set(name, {
          buffer: ctx.buffer.id,
          pos: head,
        }),
      );
    } else if (LOWER.test(name) || SETTABLE.has(name)) {
      ctx.set(marks, withMark(ctx.get(marks), name, head));
    } else {
      ctx.fail();
    }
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

/** Marks follow edits; the change sets `[` `]` and `.`. */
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
    const sorted = [...edits].sort(
      (a, b) =>
        comparePos(rangeEnd(a.range), rangeEnd(b.range)) ||
        comparePos(rangeStart(a.range), rangeStart(b.range)),
    );
    const after = rangesAfter(sorted);
    if (after.length > 0) {
      const starts = after.map(rangeStart);
      const ends = after.map(rangeEnd);
      const first = starts.reduce((a, b) => (comparePos(a, b) <= 0 ? a : b));
      const last = ends.reduce((a, b) => (comparePos(a, b) >= 0 ? a : b));
      const lastIndex = sorted.length - 1;
      const lastEnd = ends[lastIndex];
      const lastStart = starts[lastIndex];
      // typing in insert mode is many changes: `[` stays where the insert began
      const typing = ctx.mode === "insert" || ctx.mode === "replace";
      if (!typing || !next.has("[")) next.set("[", first);
      next.set("]", lastBefore(ctx, last, first));
      next.set(
        ".",
        sorted[lastIndex].text === ""
          ? lastStart
          : lastBefore(ctx, lastEnd, lastStart),
      );
    }
    ctx.set(marks, next);

    const files = new Map<string, FileMark>();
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
  const startOf = (t: TypedRange): Pos =>
    t.type === "line"
      ? { lineNumber: t.startLine, column: 1 }
      : rangeStart(t.type === "char" ? t.range : t.ranges[0]);
  const endOf = (t: TypedRange): Pos => {
    if (t.type === "line") {
      const text = ctx.buffer.getLineContent(t.endLine);
      return { lineNumber: t.endLine, column: lastGraphemeStart(text) + 1 };
    }
    const range = t.type === "char" ? t.range : t.ranges[t.ranges.length - 1];
    const end = rangeEnd(range);
    if (end.column === 1 && end.lineNumber > range.startLineNumber) {
      const line = end.lineNumber - 1;
      const text = ctx.buffer.getLineContent(line);
      return { lineNumber: line, column: lastGraphemeStart(text) + 1 };
    }
    return lastBefore(ctx, end, rangeStart(range));
  };
  const starts = targets.map(startOf);
  const ends = targets.map(endOf);
  const next = new Map(ctx.get(marks));
  next.set(
    "[",
    starts.reduce((a, b) => (comparePos(a, b) <= 0 ? a : b)),
  );
  next.set(
    "]",
    ends.reduce((a, b) => (comparePos(a, b) >= 0 ? a : b)),
  );
  ctx.set(marks, next);
}

/** The last character of the text ending at `end`, but not before `start`. */
function lastBefore(
  ctx: Pick<HookContext, "buffer">,
  end: Pos,
  start: Pos,
): Pos {
  if (comparePos(end, start) <= 0) return start;
  if (end.column > 1) {
    const text = ctx.buffer.getLineContent(end.lineNumber);
    return {
      lineNumber: end.lineNumber,
      column: Math.max(
        1,
        Math.min(end.column - 1, lastGraphemeStart(text) + 1),
      ),
    };
  }
  return start;
}

/** A jump records where it came from as `'`. */
export const recordJump = defineHook({
  id: "marks.recordJump",
  on: "jump",
  run(ctx, event) {
    ctx.set(marks, withMark(ctx.get(marks), "'", event.from));
  },
});

/** `^` is where insert mode stopped; `<` `>` are the visual selection that ended. */
export const recordMode = defineHook({
  id: "marks.recordMode",
  on: "mode",
  run(ctx, event) {
    const primary = ctx.cursors.cursors[ctx.cursors.primary];
    if (
      (event.to === "insert" || event.to === "replace") &&
      event.from !== "insert" &&
      event.from !== "replace"
    ) {
      ctx.set(marks, withMark(ctx.get(marks), "[", primary.head));
    }
    if (
      (event.from === "insert" || event.from === "replace") &&
      event.to === "normal"
    ) {
      ctx.set(marks, withMark(ctx.get(marks), "^", primary.head));
    }
    if (
      (event.from === "visual" ||
        event.from === "visualLine" ||
        event.from === "visualBlock") &&
      !(
        event.to === "visual" ||
        event.to === "visualLine" ||
        event.to === "visualBlock"
      )
    ) {
      const forward = comparePos(primary.anchor, primary.head) <= 0;
      // the cursors are not clamped yet when the mode changes
      let start = clampPos(
        ctx.buffer,
        forward ? primary.anchor : primary.head,
        "visual",
      );
      let end = clampPos(
        ctx.buffer,
        forward ? primary.head : primary.anchor,
        "visual",
      );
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
