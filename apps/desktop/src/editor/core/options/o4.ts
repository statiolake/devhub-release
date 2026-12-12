/**
 * `editor.text_width` (`:help 'textwidth'`) and `editor.join_spaces` (`:help 'joinspaces'`),
 * read by `gq` `gw` (`operators/format.ts`) and `J` (`actions/join.ts`).
 * `editor.text_width` 0 means 79 for formatting; `editor.join_spaces` is off, as Neovim's.
 */

import { defineOption } from "../registry";

export const textwidth = defineOption<number>({
  setting: "editor.text_width",
});

export const joinspaces = defineOption<boolean>({
  setting: "editor.join_spaces",
});
