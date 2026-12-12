/**
 * The completion menu's settings (`docs/editor-extensions.md`, "Completion:
 * Monaco's widget, spiked"), `editor.completion.*`, with Neovim's defaults.
 *
 * - `editor.completion.auto` (Neovim 0.12's `'autocomplete'`): typing in
 *   insert mode opens the language server's completion menu, as VS Code's
 *   quick suggestions do (`insert/completion.ts`). Off by default, as in
 *   Neovim: nothing opens it by itself, a server's trigger characters
 *   included, only `<C-n>` `<C-p>` `<C-x><C-o>` do.
 * - `editor.completion.preselect`: the menu opens with its first item
 *   selected, as Neovim's default `'completeopt'` (no `noselect`) does. Off,
 *   nothing is selected until `<C-n>` `<C-p>` select one, so `<C-y>` and
 *   `<CR>` accept nothing the person did not choose (`noselect`).
 * - `editor.completion.documentation`: the selected item's documentation
 *   (resolved by its server) beside the menu, as `'completeopt'`'s `popup`
 *   in Neovim's default `menu,popup`. On by default.
 *
 * The menu itself is always Monaco's: shown for one item too, nothing
 * typed until an item is accepted (no `'completeopt'` without `noinsert`).
 */

import { defineOption } from "../registry";

export const autocomplete = defineOption<boolean>({
  setting: "editor.completion.auto",
});

export const preselect = defineOption<boolean>({
  setting: "editor.completion.preselect",
});

export const completionDocumentation = defineOption<boolean>({
  setting: "editor.completion.documentation",
});
