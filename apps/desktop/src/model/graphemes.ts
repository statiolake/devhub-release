/** One text's characters as a person counts them: a base and its marks, a surrogate pair, an emoji's parts. */
export const GRAPHEMES = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});
