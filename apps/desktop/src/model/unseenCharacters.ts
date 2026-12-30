/**
 * Those drawn as nothing at all: joiners, direction marks, the blank
 * "letters", tag characters, Unicode's own line breaks and annotation marks.
 * A variation selector is not one: it shows, in the character before it.
 */
const NOT_DRAWN = String.raw`(?!\p{Variation_Selector})[\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u{fff9}-\u{fffb}]`;

const ONE_NOT_DRAWN = new RegExp(`^${NOT_DRAWN}$`, "u");

/**
 * Those, and what may show but says nothing to a person: control, private
 * and lone surrogate ones. They could make a line read as something else.
 */
const UNSEEN = new RegExp(
  String.raw`${NOT_DRAWN}|[\p{Cc}\p{Cf}\p{Co}\p{Cs}]`,
  "gu",
);

export function isNotDrawn(one: string): boolean {
  return ONE_NOT_DRAWN.test(one);
}

/** `text` with `put` in place of each character that is not seen. */
export function unseenAs(text: string, put: (one: string) => string): string {
  return text.replace(UNSEEN, put);
}

/** Each of them spelled, as `\u{202e}`: what somebody else wrote, read as it is. */
export function unseenSpelled(text: string): string {
  return unseenAs(
    text,
    (one) => `\\u{${one.codePointAt(0)?.toString(16) ?? ""}}`,
  );
}
