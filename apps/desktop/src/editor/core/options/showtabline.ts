/**
 * `'showtabline'` (`:help 'showtabline'`, short `stal`): when the tab strip
 * is drawn. 0 never, 1 only with two or more tab pages (the default, as
 * Vim's), 2 always. The page lays it (`page/frames.ts` `tabLineShown`); the
 * windows take the strip's row while it is hidden.
 */

import { defineOption } from "../registry";

export const showtabline = defineOption<number>({
  name: "showtabline",
  short: "stal",
  type: "number",
  default: 1,
  scope: "global",
  validate: (n) =>
    n === 0 || n === 1 || n === 2
      ? undefined
      : `E474: Invalid argument: showtabline=${String(n)}`,
});
