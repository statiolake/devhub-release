/**
 * Which of the entries a list had each entry it is to have is.
 *
 * Pure.
 */

import { isTable, valuesEqual } from "./tomlValue.js";

/** Where an entry a list is to have comes from. */
export interface PlacedEntry {
  /** Which of the entries there it is, changed or not; undefined: a new one. */
  readonly from: number | undefined;
  /** Whether that one stays where it is, the others of the list moving around it. */
  readonly stays: boolean;
}

/** The `id` of an entry of a list of things, for one that has it. */
function idOf(entry: unknown): string | undefined {
  return isTable(entry) && typeof entry["id"] === "string"
    ? entry["id"]
    : undefined;
}

/** How many values a table has, those of its tables among them. */
function sizeOf(value: unknown): number {
  return isTable(value)
    ? Object.values(value).reduce((sum: number, one) => sum + sizeOf(one), 0)
    : 1;
}

/** How many of those are the same in both. */
function inCommon(left: unknown, right: unknown): number {
  if (!isTable(left) || !isTable(right))
    return valuesEqual(left, right) ? 1 : 0;
  return Object.keys(left).reduce(
    (sum, key) =>
      Object.hasOwn(right, key) ? sum + inCommon(left[key], right[key]) : sum,
    0,
  );
}

/** How alike two things are, when at least half of what they say is the same; else 0. */
function alike(left: unknown, right: unknown): number {
  if (!isTable(left) || !isTable(right)) return 0;
  const same = inCommon(left, right);
  return same * 2 >= Math.max(sizeOf(left), sizeOf(right)) ? same : 0;
}

/**
 * Which of the entries `before` each of the entries `wanted` is.
 *
 * One with an `id` is the one of that `id`, whatever changed in it, and of
 * several the one equal to it (only the first of them is used, and the others
 * stay in the file); one without is the one equal to it. Of the rest, one is
 * the one that went and is most alike, wherever that was: an entry whose `id`
 * was changed is still the same entry. What is then left without an `id` is,
 * where as many entries went as came between two that stay, each of those
 * changed.
 */
export function align(
  before: readonly unknown[],
  wanted: readonly unknown[],
): readonly PlacedEntry[] {
  const claimed = new Set<number>();
  let last = -1;
  const from = wanted.map((entry) => {
    const id = idOf(entry);
    const find = (is: (one: unknown) => boolean): number => {
      const left = (one: unknown, index: number): boolean =>
        !claimed.has(index) && is(one);
      // The next one before any earlier one: entries can be equal.
      const next = before.findIndex(
        (one, index) => index > last && left(one, index),
      );
      return next === -1 ? before.findIndex(left) : next;
    };
    const same = find((one) => valuesEqual(one, entry));
    const at =
      same === -1 && id !== undefined ? find((one) => idOf(one) === id) : same;
    if (at === -1) return undefined;
    claimed.add(at);
    last = at;
    return at;
  });
  const claim = (index: number, at: number): void => {
    from[index] = at;
    claimed.add(at);
  };

  /** Of the entries wanted, from `start` to `end`, the ones that came. */
  const came = (start: number, end: number): number[] =>
    wanted.flatMap((_, index) =>
      index >= start && index < end && from[index] === undefined ? [index] : [],
    );
  /** Of the entries there, from `start` to `end`, the ones that went. */
  const went = (start: number, end: number): number[] =>
    before.flatMap((_, at) =>
      at >= start && at < end && !claimed.has(at) ? [at] : [],
    );

  const left = went(0, before.length);
  for (const { index, at } of came(0, wanted.length)
    .flatMap((one) =>
      left.map((other) => ({
        index: one,
        at: other,
        same: alike(before[other], wanted[one]),
      })),
    )
    .filter(({ same }) => same > 0)
    .sort((a, b) => b.same - a.same))
    if (from[index] === undefined && !claimed.has(at)) claim(index, at);

  let first = 0;
  let firstBefore = 0;
  for (const index of [...longestRising(from), wanted.length]) {
    const at = from[index] ?? before.length;
    const those = went(firstBefore, at).filter(
      (one) => idOf(before[one]) === undefined,
    );
    const these = came(first, index).filter(
      (one) => idOf(wanted[one]) === undefined,
    );
    if (these.length === those.length)
      these.forEach((one, nth) => {
        claim(one, those[nth]);
      });
    first = index + 1;
    firstBefore = at + 1;
  }

  const staying = new Set(longestRising(from));
  return from.map((at, index) => ({ from: at, stays: staying.has(index) }));
}

/** The positions of the longest run of rising numbers in `numbers`, gaps allowed, in order. */
function longestRising(
  numbers: readonly (number | undefined)[],
): readonly number[] {
  /** For each position: how long the longest run ending there is, and what is before it in it. */
  const runs: { readonly length: number; readonly previous: number }[] = [];
  let best = -1;
  numbers.forEach((number, index) => {
    let run = { length: number === undefined ? 0 : 1, previous: -1 };
    for (let at = 0; number !== undefined && at < index; at += 1) {
      const earlier = numbers[at];
      if (
        earlier !== undefined &&
        earlier < number &&
        runs[at].length >= run.length
      )
        run = { length: runs[at].length + 1, previous: at };
    }
    runs.push(run);
    if (run.length > (runs[best]?.length ?? 0)) best = index;
  });
  const positions: number[] = [];
  for (let at = best; at !== -1; at = runs[at].previous) positions.unshift(at);
  return positions;
}
