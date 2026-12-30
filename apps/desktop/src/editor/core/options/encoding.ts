import { defineOption } from "../registry";

export const encoding = defineOption({
  setting: "editor.encoding",
});

export const fallbackencoding = defineOption({
  setting: "editor.fallback_encoding",
});
