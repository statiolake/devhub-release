/**
 * `'invisibles'`: whether the characters that cannot be seen, or are taken
 * for another (`docs/editor.md` "Invisible characters"), are marked without
 * `'list'`. A DevHub option, not Vim's (Vim marks `nbsp` only under 'list',
 * by 'listchars'): on by default, it marks NBSP, the other unusual spaces,
 * zero-width characters and the controls; U+3000 stays unmarked until
 * 'list' is set. The page gives it to every window's editor
 * (`monaco/invisibles.ts`).
 */

import { defineOption } from "../registry";

export const invisibles = defineOption<boolean>({
  name: "invisibles",
  type: "boolean",
  default: true,
  scope: "global",
});
