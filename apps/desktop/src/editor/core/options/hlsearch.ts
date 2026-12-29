/**
 * The highlight options (`:help 'hlsearch'`, `editor.incremental_search`), read by
 * `actions/highlight.ts`.
 */

import { defineOption } from "../registry";

export const hlsearch = defineOption({
  setting: "editor.highlight_search",
});

export const incsearch = defineOption({
  setting: "editor.incremental_search",
});
