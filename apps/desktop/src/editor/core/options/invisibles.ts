/**
 * `editor.mark_invisibles`: whether the characters that cannot be seen, or are taken
 * for another (`docs/editor.md` "Invisible characters"), are marked without
 * `editor.show_whitespace`. A DevHub option, not Vim's (Vim marks `nbsp` only under `editor.show_whitespace`,
 * by 'listchars'): on by default, it marks NBSP, the other unusual spaces,
 * zero-width characters and the controls; U+3000 stays unmarked until
 * `editor.show_whitespace` is set. The page gives it to every window's editor
 * (`monaco/invisibles.ts`).
 */

import { defineOption } from "../registry";

export const invisibles = defineOption<boolean>({
  setting: "editor.mark_invisibles",
});
