/**
 * Insert mode's own keys (`:help ins-special-keys`), each through Monaco's
 * command at every cursor (`WindowView.insert`), so auto-indent and
 * multi-cursor typing are Monaco's. A6 adds the CTRL keys in `insert/keys.ts`,
 * A5 replace mode's typing and `<BS>` in `insert/replace.ts` (the entries
 * here are insert mode's alone where replace mode differs).
 */

import { defineInsertAction } from "../registry";
import { acceptInline } from "./inline";

/** A plain character, typed (`<Char>` gets every one no other entry claims). */
export const typeChar = defineInsertAction({
  id: "typeChar",
  keys: ["<Char>"],
  modes: ["insert"],
  run(ctx) {
    ctx.insert.type(ctx.chars[0]);
  },
});

export const newline = defineInsertAction({
  id: "newline",
  keys: ["<CR>"],
  modes: ["insert"],
  run(ctx) {
    ctx.insert.newline();
  },
});

export const backspace = defineInsertAction({
  id: "backspace",
  keys: ["<BS>"],
  modes: ["insert"],
  run(ctx) {
    ctx.insert.deleteLeft();
  },
});

export const deleteRight = defineInsertAction({
  id: "deleteRight",
  keys: ["<Del>"],
  run(ctx) {
    ctx.insert.deleteRight();
  },
});

/**
 * `<Tab>` accepts the ghost text when it is shown (`InsertContext.inline`),
 * logged as the text it typed (CP1), else types a tab.
 */
export const tab = defineInsertAction({
  id: "tab",
  keys: ["<Tab>"],
  modes: ["insert"],
  run(ctx) {
    if (acceptInline(ctx, "all")) return;
    ctx.insert.tab();
  },
});
