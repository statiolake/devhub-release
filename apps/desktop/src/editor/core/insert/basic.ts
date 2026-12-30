/**
 * Insert mode's own keys (`:help ins-special-keys`), each through Monaco's
 * command at every cursor (`WindowView.insert`). The CTRL keys are in
 * `insert/keys.ts`, replace mode's typing and `<BS>` in `insert/replace.ts`.
 */

import { atBufferStart } from "./keys";
import { defineInsertAction } from "../registry";
import { acceptSelected } from "./completion";
import { acceptInline } from "./inline";
import { formatSettings } from "../options/formatoptions";
import { autoWrap, newlineWithLeaders } from "./wrap";
import { CHAR_KEY } from "../keys";

/** `<Char>` gets every plain character no other entry claims. */
export const typeChar = defineInsertAction({
  id: "typeChar",
  keys: [CHAR_KEY],
  modes: ["insert"],
  run(ctx) {
    ctx.insert.type(ctx.chars[0]);
    autoWrap(ctx, ctx.chars[0]);
  },
});

/**
 * With an item of the completion menu selected it accepts that item instead, as
 * Vim's (`:help popupmenu-keys`).
 */
export const newline = defineInsertAction({
  id: "newline",
  keys: ["<CR>"],
  modes: ["insert"],
  run(ctx) {
    if (ctx.menu.visible() && ctx.menu.hasSelection()) {
      if (!acceptSelected(ctx)) ctx.fail();
      return;
    }
    newlineWithLeaders(ctx, formatSettings(ctx).leaderOnEnter);
  },
});

export const backspace = defineInsertAction({
  id: "backspace",
  keys: ["<BS>"],
  modes: ["insert"],
  run(ctx) {
    if (!atBufferStart(ctx)) ctx.insert.deleteLeft();
  },
});

export const deleteRight = defineInsertAction({
  id: "deleteRight",
  keys: ["<Del>"],
  run(ctx) {
    ctx.insert.deleteRight();
  },
});

export const tab = defineInsertAction({
  id: "tab",
  keys: ["<Tab>"],
  modes: ["insert"],
  run(ctx) {
    if (acceptInline(ctx, "all")) return;
    ctx.insert.tab();
  },
});
