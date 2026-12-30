/**
 * Vim's own keys for the commands whose keys DevHub's defaults took
 * (`docs/keybindings.md` "The Editor's own keys"). A test of one takes these
 * entries: each command with Vim's keys, and the default that has those keys
 * now without them.
 */

import { implementation } from "./actions/definition";
import { diagnosticFloat, diagnosticsList } from "./actions/diagnostic";
import { insertColumnOne } from "./actions/insertEntry";
import { changeOlder } from "./actions/jumps";
import { putAfterCursorEnd } from "./actions/put";
import { down, up } from "./motions/char";
import { nextDiagnostic, previousDiagnostic } from "./motions/diagnostic";
import { localDeclaration } from "./motions/searchWord";
import { formatKeepOperator, formatOperator } from "./operators/format";
import type { Entry } from "./registry";
import { vim, type Vim, type VimOptions } from "./vim.testKit";

export const VIM_DISPLACED_ENTRIES: readonly Entry[] = [
  { ...localDeclaration, keys: ["gd"] },
  { ...changeOlder, keys: ["g;"] },
  { ...diagnosticFloat, keys: [] },
  { ...putAfterCursorEnd, keys: ["gp"] },
  { ...diagnosticsList, keys: [] },
  { ...insertColumnOne, keys: ["gI"] },
  { ...implementation, keys: [] },
  { ...down, keys: [...down.keys, "<C-n>"] },
  { ...up, keys: [...up.keys, "<C-p>"] },
  { ...nextDiagnostic, keys: ["]d"] },
  { ...previousDiagnostic, keys: ["[d"] },
  { ...formatOperator, keys: ["gq"] },
  { ...formatKeepOperator, keys: ["gw"] },
];

/** A test's own entries come after them. */
export function vimWithVimKeys(
  notation: string,
  options: VimOptions = {},
): Vim {
  return vim(notation, {
    ...options,
    entries: [...VIM_DISPLACED_ENTRIES, ...(options.entries ?? [])],
  });
}
