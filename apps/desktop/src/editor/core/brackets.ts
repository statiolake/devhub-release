/** The bracket pairs of the Editor's motions, text objects and surround. */

/** A bracket and the one that closes it. */
export interface BracketPair {
  readonly open: string;
  readonly close: string;
}

/** The brackets the motions, the text objects and `ys` go by. */
export const BRACKETS = {
  paren: { open: "(", close: ")" },
  bracket: { open: "[", close: "]" },
  brace: { open: "{", close: "}" },
  angle: { open: "<", close: ">" },
} as const satisfies Readonly<Record<string, BracketPair>>;
