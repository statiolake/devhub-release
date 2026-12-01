/**
 * `'scrollanimation'`: whether a scroll animates (`docs/editor.md` "The
 * view: Monaco", decision 9). A DevHub option, not Vim's (Vim's
 * 'smoothscroll' is about wrapped lines): on, the scroll keys, `zt zz zb`,
 * the jumps that reveal the cursor and the mouse wheel scroll smoothly, as
 * VS Code's `editor.smoothScrolling` does; off, every scroll jumps. The
 * OS's reduce-motion setting turns the animation off whatever it says. The
 * page gives it to every window's editor (`monaco/options.ts`
 * `windowOptions`).
 */

import { defineOption } from "../registry";

export const scrollanimation = defineOption<boolean>({
  name: "scrollanimation",
  type: "boolean",
  default: true,
  scope: "global",
});
