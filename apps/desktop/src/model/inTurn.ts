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

/**
 * What has been asked of `key` so far is over, however it ended. Waiting takes
 * no turn: those who wait and look again (`main/shell/panesWait.ts`) would
 * otherwise be what the others wait for, for ever.
 */
export async function turnsOver<K>(turns: Turns<K>, key: K): Promise<void> {
  await turns.get(key)?.then(
    () => undefined,
    () => undefined,
  );
}

/** One queue, by itself: what it is given is done one at a time, in the order asked. */
export function oneAtATime(): <T>(ask: () => Promise<T>) => Promise<T> {
  const turns: Turns<"it"> = new Map();
  return (ask) => inTurn(turns, "it", ask);
}
