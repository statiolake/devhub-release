/**
 * What is typed to narrow a list or find a setting. (A picker ranks by its own
 * match, `picker.ts`; the find bar looks for a run of text, `find.ts`.)
 */

const folded = (text: string) => text.normalize("NFKC").toLowerCase();

/** Between them, in any order; nothing typed is had by all. */
export function hasTypedWords(
  typed: string,
  ...texts: readonly (string | undefined)[]
): boolean {
  const text = folded(texts.join("\n"));
  return folded(typed)
    .split(/\s+/u)
    .every((word) => text.includes(word));
}
