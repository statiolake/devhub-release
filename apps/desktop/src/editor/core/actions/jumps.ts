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

import { isTyping } from "../types";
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
import { clampPos, mapPos, rangesAfter, sortEdits } from "../cursors";
import { textwidth } from "../options/textwidth";
import { lastCharacter, ownStart } from "./marks";
import { defineAction, defineHook, defineMotion } from "../registry";
import type { Pos, TextEdit } from "../types";
import { rangeEnd } from "../types";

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

/**
 * Where the change is now, as Vim has it: where the first of a command's
 * edits starts, and at the last character typed. Of the edits of several
 * cursors, or of what is typed, it is the one nearest the primary cursor.
 */
function changedAt(
  ctx: HookContext,
  sorted: readonly TextEdit[],
  typing: boolean,
): Pos | undefined {
  const after = rangesAfter(sorted);
  if (after.length === 0) return undefined;
  if (!typing && ctx.cursors.cursors.length === 1)
    return ownStart(sorted[0], after[0]);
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
  const start = ownStart(sorted[best], after[best]);
  return typing
    ? lastCharacter(ctx.buffer, start, rangeEnd(after[best]))
    : start;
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
    const sorted = sortEdits(edits).map(({ edit }) => edit);
    const typing = isTyping(ctx.mode);
    const mapped = {
      ...changes,
      entries: changes.entries.map(follow),
      newStep: changes.newStep || !typing,
    };
    const at = changedAt(ctx, sorted, typing);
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
    const into = isTyping(event.to);
    const from = isTyping(event.from);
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
