/**
 * 'inccommand' (`:help 'inccommand'`): whether `:s` shows what it would do
 * while it is typed (`ex/commands/substitute.ts`). `""` shows nothing;
 * `"nosplit"` (Neovim's default) and `"split"` both draw the matches (there
 * is no preview window: the buffer is not changed while typing).
 */

import { defineOption } from "../registry";

export const inccommand = defineOption<string>({
  name: "inccommand",
  short: "icm",
  type: "string",
  default: "nosplit",
  scope: "global",
  validate: (value) =>
    value === "" || value === "nosplit" || value === "split"
      ? undefined
      : `E474: Invalid argument: inccommand=${value}`,
});
