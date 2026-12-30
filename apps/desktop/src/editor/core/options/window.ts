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
