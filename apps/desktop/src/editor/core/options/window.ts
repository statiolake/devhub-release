/**
 * The window options (`:help 'wrap'`, `editor.line_numbers`, `editor.relative_line_numbers`,
 * `editor.show_whitespace`, `editor.cursor_line`, `editor.scroll_off`): a value per window, copied to
 * a split, which the page gives that window's Monaco editor
 * (`monaco/options.ts` `windowOptions`); and the buffer's file format and
 * BOM, shown by `:set` and never set here (`info`: the file keeps its own,
 * written back as it was read).
 *
 * The defaults are the Editor's look, not Vim's where they
 * differ: line numbers are on, as in VS Code.
 */

import { defineOption } from "../registry";

export const wrap = defineOption({
  setting: "editor.wrap",
});

export const number = defineOption({
  setting: "editor.line_numbers",
});

export const relativenumber = defineOption({
  setting: "editor.relative_line_numbers",
});

export const list = defineOption({
  setting: "editor.show_whitespace",
});

export const cursorline = defineOption({
  setting: "editor.cursor_line",
});

export const scrolloff = defineOption({
  setting: "editor.scroll_off",
});

export const fileformat = defineOption({
  setting: "editor.line_ending",
  info: (buffer) => (buffer.getEOL() === "\r\n" ? "dos" : "unix"),
});

export const bomb = defineOption({
  setting: "editor.bom",
  info: () => false,
});
