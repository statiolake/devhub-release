import { useRef } from "react";

/** The same object for as long as its `key` is. */
export function useSame<T>(value: T, key: (value: T) => string): T {
  const kept = useRef(value);
  if (key(kept.current) !== key(value)) kept.current = value;
  return kept.current;
}
