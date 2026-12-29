/**
 * The name at a place in a line of code: letters, digits and `_`, of any
 * script. It is what a rename starts from, in the Editor and where a
 * language server leaves it to its client, so a name of two scripts is
 * whole; the word `*` takes ends where the script changes
 * (`editor/core/text.ts` `keywordAt`). Pure.
 */

import type { TextSpan } from "./textParts.js";

const NAME = /[\p{L}\p{N}_]+/gu;

/** The name `offset` (from 0, UTF-16) is in, or at either end of. */
export function nameAt(
  line: string,
  offset: number,
): (TextSpan & { readonly text: string }) | undefined {
  for (const { 0: text, index } of line.matchAll(NAME)) {
    const end = index + text.length;
    if (index <= offset && offset <= end) return { start: index, end, text };
  }
  return undefined;
}
