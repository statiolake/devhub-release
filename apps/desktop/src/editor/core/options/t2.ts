/**
 * `editor.quote_escape` (`:help 'quoteescape'`): the characters that escape a quote
 * inside a quoted string, Vim's default `\`. Read by the quote objects of
 * `textObjects/quote.ts` (`i"` `a"` `i'` `a'` `` i` `` `` a` ``).
 */

import { defineOption } from "../registry";

export const quoteescape = defineOption<string>({
  setting: "editor.quote_escape",
});
