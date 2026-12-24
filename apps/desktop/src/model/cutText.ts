/**
 * `text` in at most `most` characters: one longer is cut, and a `…` says so.
 * Counted by code point, so a cut never leaves half of one.
 */
export function cutTo(text: string, most: number): string {
  if (text.length <= most) return text;
  // No more of a long text than the count needs: a code point is two units at most.
  const chars = [...text.slice(0, 2 * most + 2)];
  return chars.length <= most ? text : `${chars.slice(0, most - 1).join("")}…`;
}

/** `text` on one line, its white space folded, in at most `most` characters. */
export function lineTo(text: string, most: number): string {
  return cutTo(text.replace(/\s+/gu, " ").trim(), most);
}
