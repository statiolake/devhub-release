import { useRef } from "react";

/**
 * `value` as long as it says the same. What main sends is a new object
 * through and through each time, and what is made of it is too: drawn again
 * for that, a board stuttered under typing, and its links lost their words
 * until every path was asked about anew.
 */
export function useSameShape<T>(value: T): T {
  const key = JSON.stringify(value);
  const kept = useRef({ value, key });
  if (kept.current.key !== key) kept.current = { value, key };
  return kept.current.value;
}
