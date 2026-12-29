/** Whether `value` is one of a declared `list`, and so of the list's type. */
export function isOneOf<T>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}
