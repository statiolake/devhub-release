/**
 * `'autocomplete'` (Neovim 0.12's name): typing in insert mode opens the
 * language server's completion menu, as VS Code's quick suggestions do
 * (`docs/editor-extensions.md`, "Completion: Monaco's widget, spiked"). On by default;
 * `[editor.options] autocomplete = false` keeps Vim's way: nothing opens it
 * by itself, a server's trigger characters included, only `<C-n>` `<C-p>`
 * `<C-x><C-o>` do (`insert/completion.ts`).
 */

import { defineOption } from "../registry";

export const autocomplete = defineOption<boolean>({
  name: "autocomplete",
  short: "ac",
  type: "boolean",
  default: true,
  scope: "global",
});
