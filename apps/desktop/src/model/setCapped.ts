/**
 * `value` under `key` in `map`, the last in it, keeping at most `most`: for
 * what comes without end and may never be taken back (what a server names).
 * The oldest is let go for it, and answered.
 */
export function setCapped<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  most: number,
): readonly [K, V] | undefined {
  map.delete(key);
  map.set(key, value);
  if (map.size <= most) return undefined;
  const [oldest] = map;
  map.delete(oldest![0]);
  return oldest;
}
