/** The bracket pairs of the Editor's motions, text objects and surround. */

export interface BracketPair {
  readonly open: string;
  readonly close: string;
}

export const BRACKETS = {
  paren: { open: "(", close: ")" },
  bracket: { open: "[", close: "]" },
  brace: { open: "{", close: "}" },
  angle: { open: "<", close: ">" },
} as const satisfies Readonly<Record<string, BracketPair>>;
