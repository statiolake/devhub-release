/**
 * `editor.tilde_operator` (`:help 'tildeop'`): `~` is an operator, taking a motion, as
 * `g~` does, rather than switching the case of `count` characters. Read by
 * the two entries on `~` of `operators/case.ts` (`when`).
 */

import { defineOption } from "../registry";

export const tildeop = defineOption<boolean>({
  setting: "editor.tilde_operator",
});
