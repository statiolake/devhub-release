/**
 * Normal and visual mode's shifted and CTRL cursor keys, as Vim has them
 * (`:help <S-Right>`, `:help <C-Home>`): `<S-Left>` `<S-Right>` are `b`
 * `w`, `<C-Left>` `<C-Right>` are `B` `W` (and `<M-Left>` `<M-Right>`,
 * Option+arrow on a Mac, as MacVim maps them), `<C-Home>` `<C-End>` are `gg`
 * `G`, and `<S-Up>` `<S-Down>` are `<PageUp>` `<PageDown>`. Insert mode's
 * are `insert/move.ts`.
 */

import { defineAlias } from "../registry";

const both = ["normal", "visual"] as const;

function alias(id: string, keys: readonly string[], to: string) {
  return defineAlias({ id, keys, modes: both, to });
}

export const shiftLeft = alias("shiftLeft", ["<S-Left>"], "b");
export const shiftRight = alias("shiftRight", ["<S-Right>"], "w");
export const ctrlLeft = alias("ctrlLeft", ["<C-Left>", "<M-Left>"], "B");
export const ctrlRight = alias("ctrlRight", ["<C-Right>", "<M-Right>"], "W");
export const ctrlHome = alias("ctrlHome", ["<C-Home>"], "gg");
export const ctrlEnd = alias("ctrlEnd", ["<C-End>"], "G");
export const shiftUp = alias("shiftUp", ["<S-Up>"], "<PageUp>");
export const shiftDown = alias("shiftDown", ["<S-Down>"], "<PageDown>");
