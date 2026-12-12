/**
 * Insert mode's completion (`docs/editor-extensions.md` "Completion:
 * Monaco's widget, spiked"): the language server's items in the menu
 * (`InsertContext.menu`, Monaco's suggest widget in the page).
 *
 * - `<C-x><C-o>` (omni completion) opens it; `<C-n>` `<C-p>` open it, or
 *   move its selection while it is open. Without a server for the buffer
 *   they say so. `<C-y>` accepts and `<C-e>` cancels (`insert/keys.ts`).
 * - `editor.completion.auto` (`options/ls10.ts`): a character typed opens it, as
 *   VS Code's quick suggestions do: a word character when it is closed, a
 *   server's trigger character (`.`) always, which the server is told.
 *   Only what a person typed: a macro, `:normal` and `.` open nothing.
 * - **The insert log.** An accepted item is logged as the text it typed
 *   (`acceptedLog`: what it adds to the prefix, as Vim logs it, or else
 *   `<BS>` for the prefix it replaced and the text), so `.` types it again
 *   without asking; the keys that only opened, moved or
 *   cancelled the menu are logged as nothing. Its `additionalTextEdits` (an
 *   import) are not repeated. With N cursors the log is the primary's: the
 *   prefix typed there.
 * - Leaving insert mode closes the menu.
 */

import type { HookContext, InsertContext } from "../context";
import type { AcceptedItem } from "../languageFeatures";
import { noLanguageServer } from "../languageFeatures";
import {
  autocomplete,
  completionDocumentation,
  preselect,
} from "../options/ls10";
import { defineHook, defineInsertAction } from "../registry";
import type { InsertLogItem } from "../repeat";
import { charClassAt, graphemes, ScriptClass } from "../text";

/** How the menu opens: the settings `editor.completion.documentation` and `editor.completion.preselect`. */
function shown(ctx: HookContext | InsertContext): {
  readonly popup: boolean;
  readonly preselect: boolean;
} {
  return {
    popup: ctx.option(completionDocumentation),
    preselect: ctx.option(preselect),
  };
}

/** Open the menu, or say there is no server for it. */
function open(ctx: InsertContext): void {
  if (!ctx.features.provides("completion")) {
    ctx.error(noLanguageServer(ctx.language.id, "completion"));
    return;
  }
  ctx.menu.open(shown(ctx));
  ctx.logAs([]);
}

function openOrMove(ctx: InsertContext, by: 1 | -1): void {
  if (!ctx.menu.visible()) {
    open(ctx);
    return;
  }
  ctx.menu.move(by);
  ctx.logAs([]);
}

export const omniComplete = defineInsertAction({
  id: "omniComplete",
  keys: ["<C-x><C-o>"],
  modes: ["insert"],
  run: open,
});

export const completeNext = defineInsertAction({
  id: "completeNext",
  keys: ["<C-n>"],
  modes: ["insert"],
  run: (ctx) => {
    openOrMove(ctx, 1);
  },
});

export const completePrevious = defineInsertAction({
  id: "completePrevious",
  keys: ["<C-p>"],
  modes: ["insert"],
  run: (ctx) => {
    openOrMove(ctx, -1);
  },
});

/**
 * Accept the selected item, logged as the text it typed; false when none
 * is (nothing is typed, nothing logged).
 */
export function acceptSelected(ctx: InsertContext): boolean {
  const item = ctx.menu.accept();
  ctx.logAs(item ? acceptedLog(item) : []);
  return item !== undefined;
}

/**
 * The menu's: accept its selected item, or its first when none is selected
 * (blink.cmp's `select_and_accept`). Bound by no key of DevHub's: a person
 * binds it in `completion` (insert mode while the menu shows), where the
 * same key without the menu keeps what `insert` binds it to.
 */
export const acceptCompletion = defineInsertAction({
  id: "acceptCompletion",
  keys: [],
  modes: ["insert"],
  run(ctx) {
    if (ctx.menu.visible() && !ctx.menu.hasSelection()) ctx.menu.move(1);
    if (!acceptSelected(ctx)) ctx.fail();
  },
});

/** The menu's: close it, typing nothing (`<C-e>` does too, `insert/keys.ts`). */
export const cancelCompletion = defineInsertAction({
  id: "cancelCompletion",
  keys: [],
  modes: ["insert"],
  run(ctx) {
    if (!ctx.menu.visible()) {
      ctx.fail();
      return;
    }
    ctx.menu.cancel();
    ctx.logAs([]);
  },
});

/**
 * An accepted item as the insert log has it. An item that only goes on
 * from the prefix before the cursor is what it adds (Vim's redo of a
 * completion: `fo` and `foo` log `o`); any other takes back what it
 * replaced (`<BS>`, `<Del>` for what it replaced after the cursor), then
 * types its text. A line break is `<CR>`.
 */
export function acceptedLog(item: AcceptedItem): InsertLogItem[] {
  const goesOn = item.after === "" && item.text.startsWith(item.before);
  const log: InsertLogItem[] = goesOn
    ? []
    : [
        ...graphemes(item.before).map(() => ({ key: "<BS>" })),
        ...graphemes(item.after).map(() => ({ key: "<Del>" })),
      ];
  const text = goesOn ? item.text.slice(item.before.length) : item.text;
  text.split("\n").forEach((line, i) => {
    if (i > 0) log.push({ key: "<CR>" });
    if (line !== "") log.push({ commit: line });
  });
  return log;
}

/** Whether `text`'s last character opens the menu, and with which trigger. */
function opensOn(
  ctx: HookContext,
  text: string,
): { readonly trigger?: string } | undefined {
  const last = graphemes(text).at(-1)?.text;
  if (last === undefined) return undefined;
  if (ctx.features.triggerCharacters("completion").includes(last))
    return { trigger: last };
  if (ctx.menu.visible()) return undefined;
  const cls = charClassAt(last, 0, false);
  return cls === ScriptClass.Blank || cls === ScriptClass.Punctuation
    ? undefined
    : {};
}

export const autocompleteTyped = defineHook({
  id: "completion.autocomplete",
  on: "inputDone",
  run(ctx, event) {
    if (event.typed === undefined || ctx.mode !== "insert") return;
    if (!ctx.option(autocomplete)) return;
    if (!ctx.features.provides("completion")) return;
    const how = opensOn(ctx, event.typed);
    if (how) ctx.menu.open({ ...shown(ctx), auto: true, ...how });
  },
});

export const closeOnLeaving = defineHook({
  id: "completion.closeOnLeaving",
  on: "mode",
  run(ctx, event) {
    if (event.from === "insert" && event.to !== "insert" && ctx.menu.visible())
      ctx.menu.cancel();
  },
});
