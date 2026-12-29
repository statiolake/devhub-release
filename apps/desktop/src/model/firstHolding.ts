/**
 * The first number in `[low, high)` that `holds`, or `high` when none does:
 * a binary search, so once it holds of one it must of every later one.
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
