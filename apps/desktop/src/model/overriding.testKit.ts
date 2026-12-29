/** `target`, but for what `over` says in its place: the rest is asked of it, as itself. */
export function overriding<T extends object>(target: T, over: Partial<T>): T {
  return new Proxy(target, {
    get(_, key) {
      if (Object.hasOwn(over, key)) return Reflect.get(over, key) as unknown;
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function"
        ? (value.bind(target) as unknown)
        : value;
    },
  });
}
