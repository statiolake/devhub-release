/**
 * A state (`ipc/calls.ts`) on a test's bridge, which stays `value`: who
 * listens is told it once it has begun, as a preload tells it.
 */
export function stands<T>(
  value: T,
): (listener: (value: T) => void) => () => void {
  return (listener) => {
    let listening = true;
    queueMicrotask(() => {
      if (listening) listener(value);
    });
    return () => {
      listening = false;
    };
  };
}
