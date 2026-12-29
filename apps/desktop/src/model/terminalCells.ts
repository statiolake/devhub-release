/**
 * How many cells of a grid a character takes: a terminal's, and, by grapheme,
 * the Editor's (`editor/core/text.ts`, `cellWidth`).
 */

/**
 * East Asian Wide and Fullwidth (Unicode's EastAsianWidth W and F, with
 * ambiguous-width characters single, as terminals take them): the ranges that take two
 * cells, but for the emoji (`EMOJI`). Combining marks take none.
 */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x2e80, 0x303e],
  [0x3041, 0x3247],
  [0x3250, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x18dff],
  [0x1aff0, 0x1b2ff],
  [0x1f200, 0x1f265],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

/** Drawn as a picture without being asked to (U+2705, U+1F680): two cells. */
const EMOJI = /^\p{Emoji_Presentation}/u;

const COMBINING: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f],
  [0x200b, 0x200f],
  [0x3099, 0x309a],
  [0xfe00, 0xfe0f],
];

/** Whether `code` is in one of `ranges`, both ends in it. */
export const inRanges = (
  ranges: readonly (readonly [number, number])[],
  code: number,
): boolean => ranges.some(([a, b]) => code >= a && code <= b);

/** The cells a character takes in the grid: 2 wide, 0 combining, else 1. */
export function charCells(ch: string): 0 | 1 | 2 {
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x0300) return 1;
  if (inRanges(COMBINING, code)) return 0;
  return inRanges(WIDE, code) || EMOJI.test(ch) ? 2 : 1;
}
