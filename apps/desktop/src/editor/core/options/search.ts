/**
 * The search options (`:help 'ignorecase'`, `editor.smart_case`, `editor.wrap_scan`),
 * read by `core/search.ts`'s callers: `/ ? n N` (`motions/search.ts`) and
 * the searches built on them.
 */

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
