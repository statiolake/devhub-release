/**
 * `editor.number_formats` (`:help 'nrformats'`): the number formats `CTRL-A` and
 * `CTRL-X` know besides decimal. Neovim's default `bin,hex`; `alpha` makes a
 * letter a number too. Read by `actions/increment.ts`.
 */

import { defineOption } from "../registry";

export const nrformats = defineOption<string>({
  setting: "editor.number_formats",
});
