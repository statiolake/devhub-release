/**
 * The search options (`:help 'ignorecase'`, `'smartcase'`, `'wrapscan'`),
 * read by `core/search.ts`'s callers: `/ ? n N` (`motions/search.ts`) and
 * the searches built on them.
 */

import { defineOption } from "../registry";

export const ignorecase = defineOption<boolean>({
  name: "ignorecase",
  short: "ic",
  type: "boolean",
  default: false,
  scope: "global",
});

export const smartcase = defineOption<boolean>({
  name: "smartcase",
  short: "scs",
  type: "boolean",
  default: false,
  scope: "global",
});

export const wrapscan = defineOption<boolean>({
  name: "wrapscan",
  short: "ws",
  type: "boolean",
  default: true,
  scope: "global",
});
