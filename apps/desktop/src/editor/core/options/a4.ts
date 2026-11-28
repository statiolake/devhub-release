/**
 * 'nrformats' (`:help 'nrformats'`): the number formats `CTRL-A` and
 * `CTRL-X` know besides decimal. Neovim's default `bin,hex`; `alpha` makes a
 * letter a number too. Read by `actions/increment.ts`. `octal` and
 * `unsigned` are not implemented, so they are refused rather than ignored.
 */

import { defineOption } from "../registry";

const SUPPORTED = new Set(["bin", "hex", "alpha"]);

export const nrformats = defineOption<string>({
  name: "nrformats",
  short: "nf",
  type: "string",
  default: "bin,hex",
  scope: "buffer",
  validate: (value) => {
    const bad = value
      .split(",")
      .filter((flag) => flag !== "" && !SUPPORTED.has(flag));
    return bad.length === 0
      ? undefined
      : `E474: Invalid argument: nrformats=${value}`;
  },
});
