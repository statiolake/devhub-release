/**
 * 'tildeop' (`:help 'tildeop'`): `~` is an operator, taking a motion, as
 * `g~` does, rather than switching the case of `count` characters. Read by
 * the two entries on `~` of `operators/case.ts` (`when`).
 */

import { defineOption } from "../registry";

export const tildeop = defineOption<boolean>({
  name: "tildeop",
  short: "top",
  type: "boolean",
  default: false,
  scope: "global",
});
