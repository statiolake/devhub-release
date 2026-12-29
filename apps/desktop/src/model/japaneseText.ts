/**
 * What is Japanese in a text: its letters, and the marks written with them.
 * Whether a space stands beside a character, where a name or a link ends and
 * what a word is all ask here.
 */

/** The letters (and ー, which only lengthens one), as the inside of a character class (`u`). */
const LETTERS =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u30fc";

/** The letters, and the CJK punctuation and full-width forms written among them (`u`). */
export const JAPANESE = `${LETTERS}\\u3000-\\u303f\\u30fb\\uff00-\\uffef`;

/** ASCII's punctuation in full width, and Japanese's own in half width. */
export const WIDE_PUNCTUATION =
  "\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65";

const LETTER = new RegExp(`[${LETTERS}]`, "u");
const WRITTEN = new RegExp(`[${JAPANESE}]`, "u");

/** Whether `text` has a Japanese letter in it. */
export function hasJapanese(text: string): boolean {
  return LETTER.test(text);
}

/** Whether `character` is written as Japanese is: a letter, or a mark among them. */
export function isJapanese(character: string): boolean {
  return WRITTEN.test(character);
}
