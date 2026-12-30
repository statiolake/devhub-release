/**
 * Ghost text in insert mode (`docs/language-servers.md` "Ghost text" and "Keys
 * that depend on what is shown").
 */

import { primaryOf, posEquals, leavesInsert } from "../types";
import type { InlinePart } from "../languageFeatures";
import type { HookContext, InsertContext, Pos } from "../context";
import { serves } from "../languageFeatures";
import { onMac } from "../entryKeys";
import { defineHook, defineInsertAction, defineState } from "../registry";
import { acceptedLog } from "./completion";

/**
 * Where the primary cursor was when the ghost text was last asked for or
 * acted on: `null` none; `"accepted"` a part of it was just accepted, the
 * cursor moving with it.
 */
export const inlineAt = defineState<Pos | "accepted" | null>({
  id: "inline.at",
  scope: "buffer",
  init: () => null,
});

function primary(ctx: HookContext | InsertContext): Pos {
  return primaryOf(ctx.cursors).head;
}

function dismiss(ctx: HookContext | InsertContext): void {
  ctx.inline.dismiss();
  ctx.set(inlineAt, null);
}

/** Accepted, it is logged as what it typed; `false` when none is shown. */
export function acceptInline(ctx: InsertContext, part: InlinePart): boolean {
  if (!ctx.inline.shown()) return false;
  const item = ctx.inline.accept(part);
  if (item === undefined) return false;
  ctx.logAs(acceptedLog(item));
  ctx.set(inlineAt, part === "all" ? null : "accepted");
  return true;
}

export const inlineAcceptWord = defineInsertAction({
  id: "inlineAcceptWord",
  keys: [onMac("<D-Right>")],
  modes: ["insert"],
  run(ctx) {
    if (!acceptInline(ctx, "word")) ctx.logAs([]);
  },
});

function cycle(ctx: InsertContext, by: 1 | -1): void {
  ctx.logAs([]);
  if (!serves(ctx, "inlineCompletion")) return;
  if (ctx.cursors.cursors.length > 1) return;
  ctx.set(inlineAt, primary(ctx));
  ctx.inline.cycle(by);
}

export const inlineNext = defineInsertAction({
  id: "inlineNext",
  keys: ["<M-]>", onMac("<D-]>")],
  modes: ["insert"],
  run: (ctx) => {
    cycle(ctx, 1);
  },
});

export const inlinePrevious = defineInsertAction({
  id: "inlinePrevious",
  keys: ["<M-[>", onMac("<D-[>")],
  modes: ["insert"],
  run: (ctx) => {
    cycle(ctx, -1);
  },
});

export const inlineDismiss = defineInsertAction({
  id: "inlineDismiss",
  keys: ["<C-]>"],
  modes: ["insert"],
  run(ctx) {
    ctx.logAs([]);
    dismiss(ctx);
  },
});

export const inlineTyped = defineHook({
  id: "inline.typed",
  on: "inputDone",
  run(ctx, event) {
    const at = ctx.get(inlineAt);
    if (ctx.mode !== "insert") return;
    if (event.typed !== undefined) {
      if (!ctx.features.provides("inlineCompletion")) return;
      if (ctx.cursors.cursors.length > 1) {
        if (at !== null) ctx.inline.dismiss();
        ctx.set(inlineAt, null);
        return;
      }
      ctx.set(inlineAt, primary(ctx));
      ctx.inline.request();
      return;
    }
    if (at === null) return;
    // A part accepted: the rest is shown from where the cursor went.
    if (at === "accepted") {
      ctx.set(inlineAt, ctx.inline.shown() ? primary(ctx) : null);
      return;
    }
    // A move: what was shown, or asked for, is for another place.
    if (ctx.cursors.cursors.length > 1 || !posEquals(at, primary(ctx))) {
      dismiss(ctx);
    }
  },
});

export const inlineCloseOnLeaving = defineHook({
  id: "inline.closeOnLeaving",
  on: "mode",
  run(ctx, event) {
    if (!leavesInsert(event)) return;
    if (ctx.get(inlineAt) !== null || ctx.inline.shown()) ctx.inline.dismiss();
    ctx.set(inlineAt, null);
  },
});
