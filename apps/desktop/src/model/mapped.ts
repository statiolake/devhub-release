/** `list` with `change` made to each: itself when nothing changed. */
export function mapped<T>(
  list: readonly T[],
  change: (one: T) => T,
): readonly T[] {
  const next = list.map(change);
  return next.every((one, at) => one === list[at]) ? list : next;
}
