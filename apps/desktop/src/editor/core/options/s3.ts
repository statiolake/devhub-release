/**
 * The highlight options (`:help 'hlsearch'`, `'incsearch'`), read by
 * `actions/highlight.ts`.
 */

import { defineOption } from "../registry";

export const hlsearch = defineOption<boolean>({
  name: "hlsearch",
  short: "hls",
  type: "boolean",
  default: false,
  scope: "global",
});

export const incsearch = defineOption<boolean>({
  name: "incsearch",
  short: "is",
  type: "boolean",
  default: true,
  scope: "global",
});
