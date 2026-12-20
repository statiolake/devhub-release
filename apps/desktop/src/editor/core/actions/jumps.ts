/**
 * The jump list and the change list by key (`:help CTRL-O`, `:help g;`;
 * the model is `core/jumps.ts`).
 *
 * - A jump (a motion with `jump: true`, `ctx.markJump()`) puts where the
 *   primary was on the window's jump list (`setpcmark`). `CTRL-O` goes
 *   `count` entries back, `CTRL-I` / `<Tab>` forward. They are actions, not
 *   motions, because an entry may be in another buffer: the window then
 *   shows it through the session (`editBuffer`), starting at the entry
 *   (`cursorsByBuffer`).
 * - Every change is noted on its buffer's change list; `g;` goes `count`
 *   changes back and `g,` forward, as motions (`dg;` works).
 *
 * Both lists follow edits. With N cursors the primary is what is recorded
 * and where the move goes: one cursor is left.
 */

import { jumpToBuffer } from "../../session/buffers";
import type { ChangeContext, HookContext, MotionContext } from "../context";
import {
  changeList,
  jumpList,
  moveChange,
  moveJump,
  noteChange,
  pushJump,
  type JumpEntry,
} from "../jumps";
import { clampPos, mapPos, rangesAfter } from "../cursors";
import { textwidth } from "../options/o4";
import { defineAction, defineHook, defineMotion } from "../registry";
import { lastGraphemeStart } from "../text";
import type { Pos, TextEdit } from "../types";
import { comparePos, rangeEnd, rangeStart } from "../types";

// ---- the hooks ----------------------------------------------------------------

/** A jump puts where it came from on the list (and the list is at its end). */
export const recordJumpList = defineHook({
  id: "jumps.record",
  on: "jump",
  run(ctx, event) {
    ctx.set(
      jumpList,
      pushJump(ctx.get(jumpList), { buffer: ctx.buffer.id, pos: event.from }),
    );
  },
});

/** The last character of the text ending at `end`, but not before `start`. */
function lastBefore(ctx: HookContext, end: Pos, start: Pos): Pos {
  if (comparePos(end, start) <= 0 || end.column <= 1) return start;
  const text = ctx.buffer.getLineContent(end.lineNumber);
  return {
    lineNumber: end.lineNumber,
    column: Math.max(1, Math.min(end.column - 1, lastGraphemeStart(text) + 1)),
  };
}

/** Where the primary's change is now: the one nearest the primary cursor. */
function changedAt(
  ctx: HookContext,
  sorted: readonly TextEdit[],
): Pos | undefined {
  const after = rangesAfter(sorted);
  if (after.length === 0) return undefined;
  const head = ctx.cursors.cursors[ctx.cursors.primary].head;
  let best = 0;
  let bestDistance = Infinity;
  after.forEach((range, i) => {
    const distance =
      Math.min(
        Math.abs(range.startLineNumber - head.lineNumber),
        Math.abs(range.endLineNumber - head.lineNumber),
      ) *
        100000 +
      Math.abs(range.endColumn - head.column);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  });
  const range = after[best];
  return sorted[best].text === ""
    ? rangeStart(range)
    : lastBefore(ctx, rangeEnd(range), rangeStart(range));
}

/** Both lists follow the edits, and the change is noted. */
export const followChanges = defineHook({
  id: "jumps.followChanges",
  on: "bufferChange",
  run(ctx, event) {
    const edits: TextEdit[] = event.changes.map((c) => ({
      range: c.range,
      text: c.text,
    }));
    const follow = (p: Pos) => mapPos(p, edits).pos;
    const jumps = ctx.get(jumpList);
    ctx.set(jumpList, {
      ...jumps,
      entries: jumps.entries.map((e) =>
        e.buffer === ctx.buffer.id ? { ...e, pos: follow(e.pos) } : e,
      ),
    });
    const changes = ctx.get(changeList);
    const sorted = [...edits].sort(
      (a, b) =>
        comparePos(rangeEnd(a.range), rangeEnd(b.range)) ||
        comparePos(rangeStart(a.range), rangeStart(b.range)),
    );
    const typing = ctx.mode === "insert" || ctx.mode === "replace";
    const mapped = {
      ...changes,
      entries: changes.entries.map(follow),
      newStep: changes.newStep || !typing,
    };
    const at = changedAt(ctx, sorted);
    ctx.set(
      changeList,
      at === undefined
        ? mapped
        : noteChange(mapped, at, ctx.option(textwidth) || 79),
    );
  },
});

/** Typing in insert mode is one undo step: its first change may begin a new entry. */
export const startInsertStep = defineHook({
  id: "jumps.insertStep",
  on: "mode",
  run(ctx, event) {
    const into = event.to === "insert" || event.to === "replace";
    const from = event.from === "insert" || event.from === "replace";
    if (into && !from)
      ctx.set(changeList, { ...ctx.get(changeList), newStep: true });
  },
});

// ---- CTRL-O CTRL-I -----------------------------------------------------------------

/** Go to `entry`: in this buffer by the cursor, in another through the session. */
function goTo(ctx: ChangeContext, entry: JumpEntry): void {
  if (entry.buffer === ctx.buffer.id) {
    const pos = clampPos(ctx.buffer, entry.pos, "normal");
    ctx.placeCursors([pos], 0);
    return;
  }
  const { state, window } = ctx.session;
  ctx.session.apply(
    jumpToBuffer(state, {
      window,
      cursors: ctx.cursors,
      buffer: entry.buffer,
      pos: entry.pos,
    }),
  );
}

function moveJumps(ctx: ChangeContext, count: number): void {
  const head = ctx.cursors.cursors[ctx.cursors.primary].head;
  const moved = moveJump(ctx.get(jumpList), count, {
    buffer: ctx.buffer.id,
    pos: head,
  });
  if (!moved) {
    ctx.fail();
    return;
  }
  ctx.set(jumpList, moved.list);
  goTo(ctx, moved.entry);
}

export const jumpOlder = defineAction({
  id: "jumpOlder",
  title: "ジャンプリストを戻る",
  english: "Jump Back",
  keys: ["<C-o>"],
  run: (ctx, count) => moveJumps(ctx, -count),
});

export const jumpNewer = defineAction({
  id: "jumpNewer",
  title: "ジャンプリストを進む",
  english: "Jump Forward",
  keys: ["<C-i>", "<Tab>"],
  run: (ctx, count) => moveJumps(ctx, count),
});

// ---- g; g, ----------------------------------------------------------------------

function moveChanges(ctx: MotionContext, by: number): Pos | undefined {
  const moved = moveChange(ctx.get(changeList), by);
  if ("error" in moved) {
    ctx.error(moved.error);
    return undefined;
  }
  ctx.set(changeList, moved.list);
  return clampPos(ctx.buffer, moved.pos, "normal");
}

export const changeOlder = defineMotion({
  id: "changeOlder",
  keys: [],
  type: "exclusive",
  absolute: true,
  run: (ctx, _cursor, count) => moveChanges(ctx, -count),
});

export const changeNewer = defineMotion({
  id: "changeNewer",
  keys: ["g,"],
  type: "exclusive",
  absolute: true,
  run: (ctx, _cursor, count) => moveChanges(ctx, count),
});
