/** Whether two lists have the same in the same order, one of each by `same`. */
export function sameList<T>(
  left: readonly T[],
  right: readonly T[],
  same: (one: T, other: T) => boolean = Object.is,
): boolean {
  return (
    left.length === right.length &&
    left.every((one, at) => same(one, right[at]!))
  );
}
