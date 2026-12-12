/**
 * `editor.show_tab_line` (`:help 'showtabline'`, short `stal`): when the tab strip
 * is drawn. 0 never, 1 only with two or more tab pages (the default, as
 * Vim's), 2 always. The page lays it (`page/frames.ts` `tabLineShown`); the
 * windows take the strip's row while it is hidden.
 */

import { defineOption } from "../registry";

export const showtabline = defineOption<number>({
  setting: "editor.show_tab_line",
});
