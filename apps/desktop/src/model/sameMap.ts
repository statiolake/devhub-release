export function sameMap<K, V>(
  a: ReadonlyMap<K, V>,
  b: ReadonlyMap<K, V>,
): boolean {
  return a.size === b.size && [...a].every(([key, one]) => b.get(key) === one);
}
