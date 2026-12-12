/**
 * Insert mode's own keys (`:help ins-special-keys`), each through Monaco's
 * command at every cursor (`WindowView.insert`), so auto-indent and
 * multi-cursor typing are Monaco's. A6 adds the CTRL keys in `insert/keys.ts`,
 * A5 replace mode's typing and `<BS>` in `insert/replace.ts` (the entries
 * here are insert mode's alone where replace mode differs).
 */

import { defineInsertAction } from "../registry";
import { acceptSelected } from "./completion";
import { acceptInline } from "./inline";
import { formatSettings } from "../options/formatoptions";
import { autoWrap, continueLeaders, leadersAt } from "./wrap";

/**
 * A plain character, typed (`<Char>` gets every one no other entry claims),
 * and the line wrapped when it went past `editor.text_width` (`insert/wrap.ts`).
 */
export const typeChar = defineInsertAction({
  id: "typeChar",
  keys: ["<Char>"],
  modes: ["insert"],
  run(ctx) {
    ctx.insert.type(ctx.chars[0]);
    autoWrap(ctx, ctx.chars[0]);
  },
});

/**
 * `<CR>` breaks the line; in a line comment with
 * `editor.comment_leader_on_enter`, the new line starts with its leader.
 * With an item of the completion menu selected it accepts that item
 * instead, as Vim's (`:help popupmenu-keys`). With none selected
 * (`editor.completion.preselect` off, nothing chosen) it is a line break:
 * an item nobody chose is never typed.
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
    const leaders = formatSettings(ctx).leaderOnEnter
      ? leadersAt(
          ctx,
          ctx.insert.cursors().cursors.map((c) => c.head),
        )
      : [];
    ctx.insert.newline();
    continueLeaders(ctx, leaders);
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
 * logged as the text it typed, else types a tab.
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
