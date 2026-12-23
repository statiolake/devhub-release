/** What is under way for each key (`inTurn`): a key with nothing under way is not in it. */
export type Turns<K> = Map<K, Promise<unknown>>;

/**
 * `ask`, once the last asked of `key` is over, however that ended: requests
 * may overtake each other, and these must not.
 *
 * For one queue per key whose turns always end. A queue that passes a turn
 * over when it takes too long is its own (`runtime/local.ts` `saveFile`).
 */
export function inTurn<K, T>(
  turns: Turns<K>,
  key: K,
  ask: () => Promise<T>,
): Promise<T> {
  const asked = (turns.get(key) ?? Promise.resolve()).then(ask, ask);
  turns.set(key, asked);
  const forget = (): void => {
    if (turns.get(key) === asked) turns.delete(key);
  };
  asked.then(forget, forget);
  return asked;
}
