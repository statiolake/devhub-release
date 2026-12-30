import { defineOption } from "../registry";

export const ignorecase = defineOption({
  setting: "editor.ignore_case",
});

export const smartcase = defineOption({
  setting: "editor.smart_case",
});

export const wrapscan = defineOption({
  setting: "editor.wrap_scan",
});
