/** Going from stop to stop of a list, as `]d` and `]c` do. */

/** The stop `count` on from `from` in `direction`, round the list's ends; `list` is in order and holds one at least. */
export function stopFrom<T>(
  list: readonly T[],
  from: T,
  direction: 1 | -1,
  count: number,
  compare: (a: T, b: T) => number,
): T {
  let at = from;
  for (let i = 0; i < count; i++) {
    at =
      direction === 1
        ? (list.find((stop) => compare(stop, at) > 0) ?? list[0])
        : ([...list].reverse().find((stop) => compare(stop, at) < 0) ??
          list[list.length - 1]);
  }
  return at;
}
