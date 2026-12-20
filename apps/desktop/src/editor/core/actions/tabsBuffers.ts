/**
 * Tab pages and buffers by key (`:help gt`, `:help ]b`, `:help CTRL-^`):
 * `gt` / `{N}gt` (tab N of the layout tree, `session/treeTabs.ts`) / `gT` / `{N}gT`, `]b` / `[b` (`:bn` / `:bp`, with
 * a count), `]B` / `[B` (`:blast` / `:bfirst`), and `CTRL-^` (the window's
 * alternate buffer, `{N}CTRL-^` buffer N). They are the session's
 * operations (`editor/session/`), run once for the window however many
 * cursors it has; a step that fails fails the command (a page that is not
 * there beeps, E23, E85, E86).
 */

import {
  failed,
  type BufferNumber,
  type Session,
  type Step,
} from "../../session/model";
import {
  editAlternate,
  editBuffer,
  edgeBuffer,
  stepBuffer,
  type Found,
} from "../../session/buffers";
import { nextTab, previousTab } from "../../session/treeTabs";
import type { ChangeContext } from "../context";
import { defineAction } from "../registry";

/** Edit the buffer `found` names, or fail with its error. */
function editFound(session: Session, found: Found): Step {
  return found.error === undefined
    ? editBuffer(session, { buffer: found.buffer })
    : failed(session, found.error);
}

export const nextTabPage = defineAction({
  id: "nextTabPage",
  title: "次のタブページへ",
  english: "Next Tab Page",
  keys: [],
  run: (ctx) => {
    ctx.session.apply(
      nextTab(ctx.session.state, ctx.session.tabs(), ctx.count),
    );
  },
});

export const previousTabPage = defineAction({
  id: "previousTabPage",
  title: "前のタブページへ",
  english: "Previous Tab Page",
  keys: [],
  run: (ctx) => {
    ctx.session.apply(
      previousTab(ctx.session.state, ctx.session.tabs(), ctx.count),
    );
  },
});

function bufferStep(ctx: ChangeContext, sign: 1 | -1, count: number): void {
  const { state } = ctx.session;
  ctx.session.apply(editFound(state, stepBuffer(state, sign * count)));
}

export const nextBuffer = defineAction({
  id: "nextBuffer",
  title: "次のバッファへ",
  english: "Next Buffer",
  keys: ["]b"],
  run: (ctx, count) => bufferStep(ctx, 1, count),
});

export const previousBuffer = defineAction({
  id: "previousBuffer",
  title: "前のバッファへ",
  english: "Previous Buffer",
  keys: ["[b"],
  run: (ctx, count) => bufferStep(ctx, -1, count),
});

export const lastBuffer = defineAction({
  id: "lastBuffer",
  title: "最後のバッファへ",
  english: "Last Buffer",
  keys: ["]B"],
  run(ctx) {
    const { state } = ctx.session;
    ctx.session.apply(editFound(state, edgeBuffer(state, true)));
  },
});

export const firstBuffer = defineAction({
  id: "firstBuffer",
  title: "最初のバッファへ",
  english: "First Buffer",
  keys: ["[B"],
  run(ctx) {
    const { state } = ctx.session;
    ctx.session.apply(editFound(state, edgeBuffer(state, false)));
  },
});

export const alternateBuffer = defineAction({
  id: "alternateBuffer",
  title: "直前のバッファへ",
  english: "Alternate Buffer",
  keys: ["<C-^>"],
  run(ctx) {
    const { state } = ctx.session;
    if (ctx.count === undefined) {
      ctx.session.apply(editAlternate(state));
      return;
    }
    const buffer: BufferNumber = ctx.count;
    ctx.session.apply(
      state.buffers.has(buffer)
        ? editBuffer(state, { buffer })
        : failed(state, `E86: バッファ ${String(buffer)} はありません`),
    );
  },
});
