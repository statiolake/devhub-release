/**
 * Ghost text in insert mode (`docs/language-servers.md` "Ghost text" and
 * "Keys that depend on what is shown"): the buffer's servers' inline
 * completions, drawn by the page with Monaco's inline completions
 * (`InsertContext.inline`, `page/inline.ts`).
 *
 * - **Asked by typing.** A character or IME commit a person typed in
 *   insert mode, with one cursor, a server providing `inlineCompletion`:
 *   `request()`; the page asks once typing has stopped for 75 ms, and a
 *   new request supersedes the last (its `$/cancelRequest`). A macro,
 *   `:normal` and `.` ask nothing.
 * - **The keys.** `<Tab>` accepts it (`insert/basic.ts`); on the Mac
 *   `<D-Right>` accepts a word of it (on Windows and Linux `<C-Right>` is
 *   insert mode's WORD forward, so no key does: a person binds
 *   `insert:inlineAcceptWord`); `<M-]>` show the next item and `<M-[>` the
 *   previous one (asking when none is shown), and on the Mac `<D-]>`
 *   `<D-[>` too; `<C-]>` dismisses it.
 * - **Cancelled** by a move (an input that moved the primary cursor without
 *   typing), by a second cursor and by leaving insert mode: the ghost text
 *   goes and its request is cancelled.
 * - **The insert log.** Accepted text is logged as the text typed
 *   (`acceptedLog`), so `.` types it again without asking; the keys that
 *   only cycle or dismiss are logged as nothing.
 */

import type { HookContext, InsertContext, Pos } from "../context";
import { noLanguageServer } from "../languageFeatures";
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
  return ctx.cursors.cursors[ctx.cursors.primary]!.head;
}

/** Accept `part` of the ghost text and log what it typed; `false` when none is shown. */
export function acceptInline(
  ctx: InsertContext,
  part: "all" | "word" | "line",
): boolean {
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
  if (!ctx.features.provides("inlineCompletion")) {
    ctx.error(noLanguageServer(ctx, "inlineCompletion"));
    return;
  }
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
    ctx.inline.dismiss();
    ctx.set(inlineAt, null);
  },
});

const same = (a: Pos, b: Pos): boolean =>
  a.lineNumber === b.lineNumber && a.column === b.column;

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
    if (ctx.cursors.cursors.length > 1 || !same(at, primary(ctx))) {
      ctx.inline.dismiss();
      ctx.set(inlineAt, null);
    }
  },
});

export const inlineCloseOnLeaving = defineHook({
  id: "inline.closeOnLeaving",
  on: "mode",
  run(ctx, event) {
    if (event.from !== "insert" || event.to === "insert") return;
    if (ctx.get(inlineAt) !== null || ctx.inline.shown()) ctx.inline.dismiss();
    ctx.set(inlineAt, null);
  },
});
