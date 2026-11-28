/**
 * 'whichwrap' (`:help 'whichwrap'`): the keys that move to the previous or
 * next line at the first or last character of a line. Vim's default `b,s`:
 * `<BS>` and `<Space>` wrap, `h` `l` and the arrows do not. Read by the
 * left-right motions of `motions/char.ts`.
 */

import { defineOption } from "../registry";

const FLAGS = /^[bshl<>~[\],]*$/u;

export const whichwrap = defineOption<string>({
  name: "whichwrap",
  short: "ww",
  type: "string",
  default: "b,s",
  scope: "global",
  validate: (value) =>
    FLAGS.test(value)
      ? undefined
      : `E474: Invalid argument: whichwrap=${value}`,
});
