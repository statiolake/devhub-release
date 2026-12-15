/**
 * Vim's own keys for the commands DevHub's defaults took the keys of
 * (`docs/keybindings.md`, "The Editor's own keys"): `gd` the text search
 * for a declaration, `gp`, `g;`, `gI`, `<C-n>` `<C-p>` as `j` `k`, and
 * `gq` the formatter. The Editor binds none of them by default, so a test
 * of one takes these entries (`VimOptions.entries`, `Registry.with`), as a
 * person's binding gives a command a key: each command with Vim's keys,
 * and the default that has those keys now without them.
 */

import { implementation } from "../actions/definition";
import { diagnosticFloat, diagnosticsList } from "../actions/diagnostic";
import { nextLine, previousLine } from "../actions/gui";
import { insertColumnOne } from "../actions/insertEntry";
import { changeOlder } from "../actions/jumps";
import { putAfterCursorEnd } from "../actions/put";
import { nextDiagnostic, previousDiagnostic } from "../motions/diagnostic";
import { localDeclaration } from "../motions/searchWord";
import { formatKeepOperator, formatOperator } from "../operators/format";
import type { Entry } from "../registry";
import { vim, type Vim, type VimOptions } from "./vim";

export const VIM_DISPLACED_ENTRIES: readonly Entry[] = [
  { ...localDeclaration, keys: ["gd"] },
  { ...changeOlder, keys: ["g;"] },
  { ...diagnosticFloat, keys: [] },
  { ...putAfterCursorEnd, keys: ["gp"] },
  { ...diagnosticsList, keys: [] },
  { ...insertColumnOne, keys: ["gI"] },
  { ...implementation, keys: [] },
  { ...nextLine, keys: ["<C-n>"] },
  { ...previousLine, keys: ["<C-p>"] },
  { ...nextDiagnostic, keys: ["]d"] },
  { ...previousDiagnostic, keys: ["[d"] },
  { ...formatOperator, keys: ["gq"] },
  { ...formatKeepOperator, keys: ["gw"] },
];

/** `vim` (`testing/vim.ts`) with Vim's keys for those commands; a test's own entries after them. */
export function vimWithVimKeys(
  notation: string,
  options: VimOptions = {},
): Vim {
  return vim(notation, {
    ...options,
    entries: [...VIM_DISPLACED_ENTRIES, ...(options.entries ?? [])],
  });
}
