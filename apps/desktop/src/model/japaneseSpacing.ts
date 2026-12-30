/**
 * The space between Japanese and what stands in it, a value or a word in Latin
 * letters (`docs/ui-glossary.md`).
 */

import { JAPANESE, WIDE_PUNCTUATION } from "./japaneseText.js";

/** Written in full width: Japanese letters and the punctuation between them. */
const WIDE = new RegExp(`[${JAPANESE}…]`, "u");

/** Of those, the punctuation and brackets: nothing is spaced from them. */
const PUNCTUATION = new RegExp(
  `[\\u3000-\\u3003\\u3008-\\u301f\\u30fb${WIDE_PUNCTUATION}…]`,
  "u",
);

/**
 * The pieces of a Japanese sentence put together, whatever space each brought.
 * An empty piece is not there.
 */
export function joined(...pieces: readonly string[]): string {
  return pieces
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "")
    .reduce((said, piece) => {
      const before = said.at(-1) ?? "";
      const after = piece.at(0) ?? "";
      const apart =
        said !== "" &&
        !PUNCTUATION.test(before) &&
        !PUNCTUATION.test(after) &&
        !(WIDE.test(before) && WIDE.test(after));
      return `${said}${apart ? " " : ""}${piece}`;
    }, "");
}
