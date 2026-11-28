/**
 * The buffer's indentation (`:set ts sw et`): the model's own indent options
 * (`TextBuffer.getOptions`), not values of the engine's. 'shiftwidth'
 * follows 'tabstop' until it is set, as Monaco's `indentSize: "tabSize"`
 * (Vim's `sw=0`).
 */

import { defineOption } from "../registry";

const positive = (n: number) =>
  Number.isInteger(n) && n > 0 ? undefined : "E487: Argument must be positive";

export const tabstop = defineOption<number>({
  name: "tabstop",
  short: "ts",
  type: "number",
  default: 4,
  scope: "buffer",
  backing: "tabSize",
  validate: positive,
});

export const shiftwidth = defineOption<number>({
  name: "shiftwidth",
  short: "sw",
  type: "number",
  default: 4,
  scope: "buffer",
  backing: "indentSize",
  validate: positive,
});

export const expandtab = defineOption<boolean>({
  name: "expandtab",
  short: "et",
  type: "boolean",
  default: true,
  scope: "buffer",
  backing: "insertSpaces",
});
