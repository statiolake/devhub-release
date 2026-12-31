/**
 * The jump list and the change list by key (`:help CTRL-O`, `:help g;`;
 * `docs/editor.md` "Marks, jumps, macros"). The model is `core/jumps.ts`.
 */

import { primaryOf, isTyping } from "../types";
import { jumpToBuffer } from "../../session/buffers";
import type { ChangeContext, HookContext, MotionContext } from "../context";
import {
  changeList,
  jumpList,
  moveChange,
  moveJump,
  noteChange,
  pushJump,
  type BufferPlace,
} from "../jumps";
import { clampPos, mapPos, rangesAfter, inOrder } from "../cursors";
import { textwidth, widthOf } from "../options/textwidth";
import { lastCharacter, ownStart } from "./marks";
import { defineAction, defineHook, defineMotion, landsOn } from "../registry";
import type { Pos, TextEdit } from "../types";
import { rangeEnd } from "../types";

// ---- the hooks ----------------------------------------------------------------

export const recordJumpList = defineHook({
  id: "jumps.record",
  on: "jump",
  run(ctx, event) {
    ctx.set(
      jumpList,
      pushJump(ctx.get(jumpList), { bufferId: ctx.buffer.id, pos: event.from }),
    );
  },
});

/**
 * Where the change is now (`docs/editor.md` "Marks, jumps, macros"). Of the
 * edits of several cursors, or of what is typed, it is the one nearest the
 * primary cursor.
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
  const head = primaryOf(ctx.cursors).head;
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

export const followChanges = defineHook({
  id: "jumps.followChanges",
  on: "bufferChange",
  run(ctx, event) {
    const edits = event.changes;
    const follow = (p: Pos) => mapPos(p, edits).pos;
    const jumps = ctx.get(jumpList);
    ctx.set(jumpList, {
      ...jumps,
      entries: jumps.entries.map((e) =>
        e.bufferId === ctx.buffer.id ? { ...e, pos: follow(e.pos) } : e,
      ),
    });
    const changes = ctx.get(changeList);
    const sorted = inOrder(edits);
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
        : noteChange(mapped, at, widthOf(ctx.option(textwidth))),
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

function goTo(ctx: ChangeContext, entry: BufferPlace): void {
  if (entry.bufferId === ctx.buffer.id) {
    const pos = clampPos(ctx.buffer, entry.pos, "normal");
    ctx.placeCursors([pos], 0);
    return;
  }
  const { state, windowId: window } = ctx.session;
  ctx.session.apply(
    jumpToBuffer(state, {
      windowId: window,
      cursors: ctx.cursors,
      bufferId: entry.bufferId,
      pos: entry.pos,
    }),
  );
}

function moveJumps(ctx: ChangeContext, count: number): void {
  const head = primaryOf(ctx.cursors).head;
  const moved = moveJump(ctx.get(jumpList), count, {
    bufferId: ctx.buffer.id,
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
  if (moved.kind === "refused") {
    ctx.error(moved.refusal);
    return undefined;
  }
  ctx.set(changeList, moved.value.list);
  return clampPos(ctx.buffer, moved.value.pos, "normal");
}

export const changeOlder = defineMotion({
  id: "changeOlder",
  keys: [],
  type: "exclusive",
  absolute: true,
  run: (ctx, _cursor, count) => landsOn(moveChanges(ctx, -count)),
});

export const changeNewer = defineMotion({
  id: "changeNewer",
  keys: ["g,"],
  type: "exclusive",
  absolute: true,
  run: (ctx, _cursor, count) => landsOn(moveChanges(ctx, count)),
});
