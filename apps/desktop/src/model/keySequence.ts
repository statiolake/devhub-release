/**
 * A sequence of keys (`<C-w>` `v`) as one word, to look it up by, and what a
 * typed sequence is to a bound one.
 */

import type { Key } from "./vimKeys.js";

const BETWEEN = "\u0000";

/** `keys` as one word: no two sequences have the same. */
export const sequenceId = (keys: readonly Key[]): string => keys.join(BETWEEN);

/** The keys `sequenceId` made `id` of. */
export const keysOfSequence = (id: string): readonly Key[] => id.split(BETWEEN);

/** The sequences that begin `keys` and are not all of it, the shortest first. */
export const beginningsOf = (keys: readonly Key[]): (readonly Key[])[] =>
  keys.slice(1).map((_, i) => keys.slice(0, i + 1));

/** Whether `typed` is all of `bound` or begins it. */
export function typedOf(
  bound: readonly Key[],
  typed: readonly Key[],
): "all" | "beginning" | undefined {
  if (typed.length > bound.length) return undefined;
  if (typed.some((key, i) => key !== bound[i])) return undefined;
  return typed.length === bound.length ? "all" : "beginning";
}
