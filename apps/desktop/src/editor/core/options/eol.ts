/**
 * 'endofline' and 'fixendofline' (`:help 'eol'`, `:help 'fixeol'`): how a
 * file's last line end is written. The buffer holds the file's lines; its
 * final line end ends the last one and is not a line of its own (`G` is the
 * last line of text, not an empty one after it).
 *
 * - 'eol' is whether the file's last line was ended when it was read. In the
 *   page it is the file's (`FileState.eol`, `OptionStore.bind`), and
 *   `:set noeol` changes it as Vim's does. Without a page (the tests) it is
 *   a plain buffer option.
 * - 'fixeol' (on, Vim's default) writes the last line ended whatever 'eol'
 *   says; with `nofixeol` a file read without a final line end is written
 *   without one (`[noeol]`).
 */

import { defineOption } from "../registry";

export const endofline = defineOption<boolean>({
  name: "endofline",
  short: "eol",
  type: "boolean",
  default: true,
  scope: "buffer",
});

export const fixendofline = defineOption<boolean>({
  name: "fixendofline",
  short: "fixeol",
  type: "boolean",
  default: true,
  scope: "buffer",
});
