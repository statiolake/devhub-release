/**
 * A test file's local time zone, pinned for the dates it formats.
 *
 * Setting `process.env.TZ` moves the zone only in a process's main thread:
 * in a worker thread (`scripts/test-local.sh` runs vitest on threads) the
 * assignment changes that thread's copy of the environment and nothing else,
 * so the dates are still formatted in the zone the run started in. Here the
 * zone is given to each of `Date`'s locale formatters instead, which every
 * pool honours: a caller that names a zone of its own keeps it.
 */

import { afterAll, beforeAll, vi } from "vitest";

const FORMATTERS = [
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
] as const;

export function pinTimeZone(timeZone: string): void {
  const spies: { mockRestore(): void }[] = [];
  beforeAll(() => {
    for (const name of FORMATTERS) {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this` below
      const format = Date.prototype[name];
      spies.push(
        vi
          .spyOn(Date.prototype, name)
          .mockImplementation(function (
            this: Date,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
          ) {
            return format.call(this, locales, { timeZone, ...options });
          }),
      );
    }
  });
  afterAll(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });
}
