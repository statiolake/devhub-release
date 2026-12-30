/**
 * A binary search, so once it `holds` of one number it must of every later one.
 * `high` when it holds of none.
 */
export function firstHolding(
  low: number,
  high: number,
  holds: (at: number) => boolean,
): number {
  while (low < high) {
    const middle = (low + high) >> 1;
    if (holds(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}
