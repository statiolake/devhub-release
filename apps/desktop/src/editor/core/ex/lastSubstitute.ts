/**
 * What `:s` keeps for the next: `:&` and `:&&` repeat it, `:g` and a range's
 * `\&` search its pattern.
 */

import { defineState } from "../registry";
import type { Pattern } from "../search";

export interface SubstituteFlags {
  readonly all: boolean;
  readonly ask: boolean;
  readonly count: boolean;
  /** `e` not given: no match is an error. */
  readonly error: boolean;
  readonly print: boolean;
  readonly number: boolean;
  readonly list: boolean;
  /** `i` ignores case, `I` matches it, `undefined` follows the options. */
  readonly ignoreCase: boolean | undefined;
}

/** `:s` with none given. */
export const NO_FLAGS: SubstituteFlags = {
  all: false,
  ask: false,
  count: false,
  error: true,
  print: false,
  number: false,
  list: false,
  ignoreCase: undefined,
};

/** The last `:s`: its pattern (`\&`, `:&`), replacement and flags (`:&&`). */
export interface LastSubstitute extends Pattern {
  /** `undefined` where only `:g` named the pattern: there is nothing to repeat. */
  readonly replacement: string | undefined;
  readonly flags: SubstituteFlags;
}

export const lastSubstitute = defineState<LastSubstitute | undefined>({
  id: "substitute.last",
  scope: "engine",
  init: () => undefined,
});
