/**
 * The completion menu's settings (`docs/language-servers.md` "Completion:
 * Monaco's widget"). The menu itself is always Monaco's: shown for one item
 * too, nothing typed until an item is accepted (no `'completeopt'` without
 * `noinsert`).
 */

import { defineOption } from "../registry";

export const autocomplete = defineOption({
  setting: "editor.completion.auto",
});

export const preselect = defineOption({
  setting: "editor.completion.preselect",
});

export const completionDocumentation = defineOption({
  setting: "editor.completion.documentation",
});
