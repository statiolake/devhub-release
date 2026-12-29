/**
 * Tab pages and buffers by key (`:help gt`, `:help ]b`, `:help CTRL-^`):
 * `gt` / `{N}gt` (tab N of the layout tree, `session/treeTabs.ts`) / `gT` / `{N}gT`, `]b` / `[b` (`:bn` / `:bp`, with
 * a count), `]B` / `[B` (`:blast` / `:bfirst`), and `CTRL-^` (the window's
 * alternate buffer, `{N}CTRL-^` buffer N). They are the session's
 * operations (`editor/session/`), run once for the window however many
 * cursors it has; a step that fails fails the command (a page that is not
 * there beeps, E23, E85, E86).
 */

import { vimError } from "../../../model/vimErrors";
import { failed } from "../../session/model";
import {
  alternateBuffer as alternateOf,
  editBuffer,
  edgeBuffer,
  stepBuffer,
  type FoundBuffer,
} from "../../session/buffers";
import { nextTab, previousTab } from "../../session/treeTabs";
import type { ChangeContext } from "../context";
import { defineAction } from "../registry";

/** Edit the buffer `found` names, or fail with its error. */
export function editFound(
  ctx: Pick<ChangeContext, "buffer" | "markJump" | "session">,
  found: FoundBuffer,
): void {
  const { state } = ctx.session;
  // Another buffer is a jump (Vim's setpcmark): `CTRL-O` comes back.
  if (found.error === undefined && found.buffer !== ctx.buffer.id)
    ctx.markJump();
  ctx.session.apply(
    found.error === undefined
      ? editBuffer(state, { buffer: found.buffer })
      : failed(state, found.error),
  );
}

/** Edit the first buffer of the list, or the last. */
export function editEdge(
  ctx: Parameters<typeof editFound>[0],
  last: boolean,
): void {
  editFound(ctx, edgeBuffer(ctx.session.state, last));
}

export const nextTabPage = defineAction({
  id: "nextTabPage",
  title: "次のタブページへ",
  english: "Next Tab Page",
  keys: [],
  apart: true,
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
  apart: true,
  run: (ctx) => {
    ctx.session.apply(
      previousTab(ctx.session.state, ctx.session.tabs(), ctx.count),
    );
  },
});

function bufferStep(ctx: ChangeContext, sign: 1 | -1, count: number): void {
  editFound(ctx, stepBuffer(ctx.session.state, sign * count));
}

export const nextBuffer = defineAction({
  id: "nextBuffer",
  title: "次のバッファへ",
  english: "Next Buffer",
  keys: ["]b"],
  apart: true,
  run: (ctx, count) => bufferStep(ctx, 1, count),
});

export const previousBuffer = defineAction({
  id: "previousBuffer",
  title: "前のバッファへ",
  english: "Previous Buffer",
  keys: ["[b"],
  apart: true,
  run: (ctx, count) => bufferStep(ctx, -1, count),
});

export const lastBuffer = defineAction({
  id: "lastBuffer",
  title: "最後のバッファへ",
  english: "Last Buffer",
  keys: ["]B"],
  apart: true,
  run(ctx) {
    editEdge(ctx, true);
  },
});

export const firstBuffer = defineAction({
  id: "firstBuffer",
  title: "最初のバッファへ",
  english: "First Buffer",
  keys: ["[B"],
  apart: true,
  run(ctx) {
    editEdge(ctx, false);
  },
});

export const alternateBuffer = defineAction({
  id: "alternateBuffer",
  title: "直前のバッファへ",
  english: "Alternate Buffer",
  keys: ["<C-^>"],
  apart: true,
  run(ctx) {
    const { state } = ctx.session;
    const buffer = ctx.count;
    if (buffer === undefined) editFound(ctx, alternateOf(state));
    else
      editFound(
        ctx,
        state.buffers.has(buffer)
          ? { buffer }
          : { error: vimError.noBufferNumbered(buffer) },
      );
  },
});
