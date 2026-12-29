/**
 * `editor.text_width` (`:help 'textwidth'`) and `editor.join_spaces` (`:help 'joinspaces'`),
 * read by `gq` `gw` (`operators/format.ts`) and `J` (`actions/join.ts`).
 * `editor.join_spaces` is off, as Neovim's.
 */

import { defineOption } from "../registry";

export const textwidth = defineOption({
  setting: "editor.text_width",
});

/** The width a command that needs one takes `editor.text_width` for: 79 where it is 0. */
export function widthOf(textWidth: number): number {
  return textWidth || 79;
}

export const joinspaces = defineOption({
  setting: "editor.join_spaces",
});
