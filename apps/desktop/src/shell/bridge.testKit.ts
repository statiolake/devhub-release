/** A bridge that hears nothing and answers nothing, but for `own`'s members. */
export function quietBridge<T>(own: Record<string, unknown> = {}): T {
  return new Proxy(own, {
    get: (target, name: string) =>
      target[name] ??
      (name.startsWith("on")
        ? () => () => undefined
        : () => Promise.resolve(undefined)),
  }) as unknown as T;
}
