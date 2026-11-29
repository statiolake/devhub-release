/**
 * The window options (`:help 'wrap'`, `'number'`, `'relativenumber'`,
 * `'list'`, `'cursorline'`, `'scrolloff'`): a value per window, copied to
 * a split, which the page gives that window's Monaco editor
 * (`monaco/options.ts` `windowOptions`); and the buffer's file format and
 * BOM, shown by `:set` and never set here (`info`: the file keeps its own,
 * written back as it was read).
 *
 * The defaults are the Editor's look (decision 9), not Vim's where they
 * differ: line numbers are on, as in VS Code.
 */

import { defineOption } from "../registry";

export const wrap = defineOption<boolean>({
  name: "wrap",
  type: "boolean",
  default: true,
  scope: "window",
});

export const number = defineOption<boolean>({
  name: "number",
  short: "nu",
  type: "boolean",
  default: true,
  scope: "window",
});

export const relativenumber = defineOption<boolean>({
  name: "relativenumber",
  short: "rnu",
  type: "boolean",
  default: false,
  scope: "window",
});

export const list = defineOption<boolean>({
  name: "list",
  type: "boolean",
  default: false,
  scope: "window",
});

export const cursorline = defineOption<boolean>({
  name: "cursorline",
  short: "cul",
  type: "boolean",
  default: false,
  scope: "window",
});

export const scrolloff = defineOption<number>({
  name: "scrolloff",
  short: "so",
  type: "number",
  default: 0,
  scope: "window",
  validate: (n) =>
    Number.isInteger(n) && n >= 0
      ? undefined
      : `E487: Argument must be positive: scrolloff=${String(n)}`,
});

export const fileformat = defineOption<string>({
  name: "fileformat",
  short: "ff",
  type: "string",
  default: "unix",
  scope: "buffer",
  info: (buffer) => (buffer.getEOL() === "\r\n" ? "dos" : "unix"),
});

export const bomb = defineOption<boolean>({
  name: "bomb",
  type: "boolean",
  default: false,
  scope: "buffer",
  info: () => false,
});
