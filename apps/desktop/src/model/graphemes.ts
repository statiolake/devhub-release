/** One text's characters as a person counts them: a base and its marks, a surrogate pair, an emoji's parts. */
export const GRAPHEMES = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

export interface Grapheme {
  /** The UTF-16 offset it starts at. */
  readonly index: number;
  readonly text: string;
}

export function isOneCharacter(text: string): boolean {
  // Asked of every key pressed: one code unit is one, with nothing to segment.
  return text.length === 1 || graphemes(text).length === 1;
}

export function graphemes(text: string): Grapheme[] {
  return [...GRAPHEMES.segment(text)].map((s) => ({
    index: s.index,
    text: s.segment,
  }));
}
