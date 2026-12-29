/** A map of what was asked under each key, as `keptUnlessFailed` uses it. */
interface KeptAnswers<K, T> {
  get(key: K): Promise<T> | undefined;
  set(key: K, answer: Promise<T>): unknown;
  delete(key: K): unknown;
}

/**
 * What is made under `key` once: whoever asks while it is made, or after,
 * shares it. A failure is not kept, so the next ask makes it again.
 */
export function keptUnlessFailed<K, T>(
  kept: KeptAnswers<K, T>,
  key: K,
  make: () => Promise<T>,
): Promise<T> {
  const known = kept.get(key);
  if (known !== undefined) return known;
  const made = make();
  kept.set(key, made);
  made.catch(() => kept.delete(key));
  return made;
}
