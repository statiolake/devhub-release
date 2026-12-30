/**
 * Monaco's language id (`rust`, `plaintext`), in the page the text model's own
 * (`docs/editor.md` "Settings").
 */

import { defineOption } from "../registry";

export const filetype = defineOption({
  setting: "editor.language",
});
