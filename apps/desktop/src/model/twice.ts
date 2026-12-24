/** The first of `items` that has the key of one before it, and that one: each by its place. */
export function firstTwice<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): { readonly at: number; readonly before: number } | undefined {
  const seen = new Map<string, number>();
  for (const [at, item] of items.entries()) {
    const key = keyOf(item);
    const before = seen.get(key);
    if (before !== undefined) return { at, before };
    seen.set(key, at);
  }
  return undefined;
}
