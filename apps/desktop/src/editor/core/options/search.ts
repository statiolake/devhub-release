/**
 * The search options (`:help 'ignorecase'`, `editor.smart_case`, `editor.wrap_scan`),
 * read by `core/search.ts`'s callers: `/ ? n N` (`motions/search.ts`) and
 * the searches built on them.
 */

import { defineOption } from "../registry";

export const ignorecase = defineOption<boolean>({
  setting: "editor.ignore_case",
});

export const smartcase = defineOption<boolean>({
  setting: "editor.smart_case",
});

export const wrapscan = defineOption<boolean>({
  setting: "editor.wrap_scan",
});
