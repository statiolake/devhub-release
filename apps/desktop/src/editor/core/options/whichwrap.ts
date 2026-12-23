/**
 * `editor.which_wrap` (`:help 'whichwrap'`): the keys that move to the previous or
 * next line at the first or last character of a line. Vim's default `b,s`:
 * `<BS>` and `<Space>` wrap, `h` `l` and the arrows do not. Read by the
 * left-right motions of `motions/char.ts` and insert mode's arrows (`[` `]`).
 */

import type { CommandContext } from "../context";
import { defineOption } from "../registry";

export const whichwrap = defineOption<string>({
  setting: "editor.which_wrap",
});

/** Whether the key `flag` stands for goes on to the next line. */
export function wraps(
  ctx: Pick<CommandContext, "option">,
  flag: string,
): boolean {
  return ctx.option(whichwrap).includes(flag);
}
