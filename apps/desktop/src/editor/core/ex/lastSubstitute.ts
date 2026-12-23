/**
 * What `:s` keeps for the next: `:&` and `:&&` repeat it, `:g` and a range's
 * `\&` search its pattern.
 */

import { defineState } from "../registry";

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
export interface LastSubstitute {
  readonly pattern: string;
  /** The pattern was the last search's: `editor.smart_case` is off for it. */
  readonly noSmartcase: boolean;
  readonly replacement: string;
  readonly flags: SubstituteFlags;
}

export const lastSubstitute = defineState<LastSubstitute | undefined>({
  id: "substitute.last",
  scope: "engine",
  init: () => undefined,
});
