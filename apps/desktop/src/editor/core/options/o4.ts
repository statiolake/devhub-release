/**
 * 'textwidth' (`:help 'textwidth'`) and 'joinspaces' (`:help 'joinspaces'`),
 * read by `gq` `gw` (`operators/format.ts`) and `J` (`actions/join.ts`).
 * 'textwidth' 0 means 79 for formatting; 'joinspaces' is off, as Neovim's.
 */

import { defineOption } from "../registry";

export const textwidth = defineOption<number>({
  name: "textwidth",
  short: "tw",
  type: "number",
  default: 0,
  scope: "buffer",
  validate: (value) =>
    Number.isInteger(value) && value >= 0
      ? undefined
      : "E487: Argument must be positive",
});

export const joinspaces = defineOption<boolean>({
  name: "joinspaces",
  short: "js",
  type: "boolean",
  default: false,
  scope: "global",
});
