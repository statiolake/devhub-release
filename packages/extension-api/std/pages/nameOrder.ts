/**
 * Names sort the way the reader's language sorts them, digits included, and
 * case aside.
 *
 * One collator for every comparison: `localeCompare` with options builds a
 * collator per call, and an order may be worked out for every row of a long
 * list, over and over.
 */
const NAMES = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function byName(left: string, right: string): number {
  return NAMES.compare(left, right);
}

/** The order of what no person reads as a name (a key, a path in a record): the same on every machine. */
export function byCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
