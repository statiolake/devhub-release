/**
 * Insert mode's completion (`docs/language-servers.md` "Completion: Monaco's
 * widget").
 */

import { graphemes } from "../../../model/graphemes";
import type { HookContext, InsertContext } from "../context";
import {
  type MenuOpening,
  type AcceptedItem,
  serves,
  triggerTyped,
} from "../languageFeatures";
import {
  autocomplete,
  completionDocumentation,
  preselect,
} from "../options/autocomplete";
import { defineHook, defineInsertAction } from "../registry";
import type { InsertLogItem } from "../repeat";
import { charClassAt, ScriptClass } from "../text";
import { leavesInsert } from "../types";

function shown(
  ctx: HookContext | InsertContext,
): Pick<MenuOpening, "popup" | "preselect"> {
  return {
    popup: ctx.option(completionDocumentation),
    preselect: ctx.option(preselect),
  };
}

function open(ctx: InsertContext): void {
  if (!serves(ctx, "completion")) return;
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

/** False when none is selected: nothing is typed, nothing logged. */
export function acceptSelected(ctx: InsertContext): boolean {
  const item = ctx.menu.accept();
  ctx.logAs(item ? acceptedLog(item) : []);
  return item !== undefined;
}

/**
 * `<Tab>` in `completion` (insert mode while the menu shows): without the menu
 * the key keeps what `insert` binds it to.
 */
export const acceptCompletion = defineInsertAction({
  id: "acceptCompletion",
  keys: ["<Tab>"],
  modes: ["completion"],
  run(ctx) {
    if (ctx.menu.visible() && !ctx.menu.hasSelection()) ctx.menu.move(1);
    if (!acceptSelected(ctx)) ctx.fail();
  },
});

/** `<C-e>` does too (`insert/keys.ts`). */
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
 * from the prefix before the cursor, with nothing to replace after it, is
 * what it adds (Vim's redo of a completion: `fo` and `foo` log `o`); any
 * other takes back what it replaced (a `<BS>` per character, a `<Del>` per
 * character after the cursor), then types its text. A line break is `<CR>`.
 */
export function acceptedLog(item: AcceptedItem): InsertLogItem[] {
  const goesOn = item.after === "" && item.text.startsWith(item.before);
  const log: InsertLogItem[] = goesOn
    ? []
    : [
        ...graphemes(item.before).map(
          (): InsertLogItem => ({ kind: "key", key: "<BS>" }),
        ),
        ...graphemes(item.after).map(
          (): InsertLogItem => ({ kind: "key", key: "<Del>" }),
        ),
      ];
  const text = goesOn ? item.text.slice(item.before.length) : item.text;
  text.split("\n").forEach((line, i) => {
    if (i > 0) log.push({ kind: "key", key: "<CR>" });
    if (line !== "") log.push({ kind: "commit", text: line });
  });
  return log;
}

function opensOn(
  ctx: HookContext,
  text: string,
): { readonly trigger?: string } | undefined {
  const last = graphemes(text).at(-1)?.text;
  if (last === undefined) return undefined;
  const trigger = triggerTyped(ctx.features, "completion", text);
  if (trigger !== undefined) return { trigger };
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
    if (event.typed === undefined) return;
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
    if (leavesInsert(event) && ctx.menu.visible()) ctx.menu.cancel();
  },
});
