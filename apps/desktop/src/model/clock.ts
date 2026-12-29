/**
 * Time, as what waits on it is handed it: a moment is a number, ms since the
 * epoch; a length is in ms. The one clock (`SYSTEM_CLOCK`) in DevHub, one a
 * test moves by hand in its place.
 */
export interface Clock {
  now(): number;
  /** Runs `run` once, `ms` from now, unless the function returned is called first. */
  after(ms: number, run: () => void): () => void;
}

/** The longest delay a timer takes. */
export const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * This machine's. A wait longer than a timer takes ends early, and one across
 * the machine's sleep may end late: who waits for a moment looks at `now`. No
 * wait keeps the process alive.
 */
export const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer: unknown = setTimeout(run, Math.min(ms, LONGEST_TIMER_MS));
    // Node's; a page's is a number, and no process hangs on it.
    if (typeof timer === "object") (timer as { unref(): void }).unref();
    return () => {
      clearTimeout(timer as ReturnType<typeof setTimeout>);
    };
  },
};

/** `ms` on `clock`, awaited. */
export function sleep(clock: Pick<Clock, "after">, ms: number): Promise<void> {
  return new Promise((resolve) => {
    clock.after(ms, resolve);
  });
}

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
