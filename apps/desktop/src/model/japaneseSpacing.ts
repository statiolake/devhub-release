/**
 * The space between Japanese and what stands in it, a value or a word in
 * Latin letters (`docs/ui-glossary.md`): one half-width space between the
 * two, none between Japanese and Japanese, none beside Japanese punctuation
 * or a bracket.
 */

/** Written in full width: Japanese letters and the punctuation between them. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\u30fb\u30fc\uff00-\uffef…]/u;

/** Of those, the punctuation and brackets: nothing is spaced from them. */
const PUNCTUATION =
  /[\u3000-\u3003\u3008-\u301f\u30fb\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65…]/u;

/**
 * The pieces of a Japanese sentence put together, each edge spaced by what
 * stands on its two sides, whatever space a piece brought. A piece that is
 * empty is not there.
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
