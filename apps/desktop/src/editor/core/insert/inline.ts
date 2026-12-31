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

type InlineAt =
  | { readonly kind: "none" }
  /** Where the primary cursor was when it was last asked for or acted on. */
  | { readonly kind: "at"; readonly pos: Pos }
  /** A part of it was just accepted, the cursor moving with it. */
  | { readonly kind: "accepted" };

const NONE: InlineAt = { kind: "none" };

/** The ghost text's place. */
export const inlineAt = defineState<InlineAt>({
  id: "inline.at",
  scope: "buffer",
  init: () => NONE,
});

function primary(ctx: HookContext | InsertContext): Pos {
  return primaryOf(ctx.cursors).head;
}

const atPrimary = (ctx: HookContext | InsertContext): InlineAt => ({
  kind: "at",
  pos: primary(ctx),
});

function dismiss(ctx: HookContext | InsertContext): void {
  ctx.inline.dismiss();
  ctx.set(inlineAt, NONE);
}

/** Accepted, it is logged as what it typed; `false` when none is shown. */
export function acceptInline(ctx: InsertContext, part: InlinePart): boolean {
  if (!ctx.inline.shown()) return false;
  const item = ctx.inline.accept(part);
  if (item === undefined) return false;
  ctx.logAs(acceptedLog(item));
  ctx.set(inlineAt, part === "all" ? NONE : { kind: "accepted" });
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
  ctx.set(inlineAt, atPrimary(ctx));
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
        if (at.kind !== "none") ctx.inline.dismiss();
        ctx.set(inlineAt, NONE);
        return;
      }
      ctx.set(inlineAt, atPrimary(ctx));
      ctx.inline.request();
      return;
    }
    if (at.kind === "none") return;
    // A part accepted: the rest is shown from where the cursor went.
    if (at.kind === "accepted") {
      ctx.set(inlineAt, ctx.inline.shown() ? atPrimary(ctx) : NONE);
      return;
    }
    // A move: what was shown, or asked for, is for another place.
    if (ctx.cursors.cursors.length > 1 || !posEquals(at.pos, primary(ctx))) {
      dismiss(ctx);
    }
  },
});

export const inlineCloseOnLeaving = defineHook({
  id: "inline.closeOnLeaving",
  on: "mode",
  run(ctx, event) {
    if (!leavesInsert(event)) return;
    if (ctx.get(inlineAt).kind !== "none" || ctx.inline.shown())
      ctx.inline.dismiss();
    ctx.set(inlineAt, NONE);
  },
});
