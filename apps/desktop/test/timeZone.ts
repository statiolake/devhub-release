/**
 * A test file's local time zone, pinned for the dates it formats.
 *
 * Setting `process.env.TZ` moves the zone only in a process's main thread:
 * in a worker thread (vitest runs on them: `vite.config.ts`, `pool`) the
 * assignment changes that thread's copy of the environment and nothing else,
 * so the dates are still read in the zone the run started in. Here the zone is
 * given to each of `Date`'s locale formatters instead, and to the readers of
 * its local parts, which every pool honours: a caller that names a zone of
 * its own keeps it.
 */

import { afterAll, beforeAll, vi } from "vitest";

const FORMATTERS = [
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
] as const;

/** The readers of a date's local parts, each by what the formatter calls it. */
const PARTS = [
  ["getFullYear", "year"],
  ["getMonth", "month"],
  ["getDate", "day"],
  ["getHours", "hour"],
  ["getMinutes", "minute"],
] as const;

export function pinTimeZone(timeZone: string): void {
  const spies: { mockRestore(): void }[] = [];
  beforeAll(() => {
    for (const name of FORMATTERS) {
      const format = Date.prototype[name];
      spies.push(
        vi.spyOn(Date.prototype, name).mockImplementation(function (
          this: Date,
          locales?: Intl.LocalesArgument,
          options?: Intl.DateTimeFormatOptions,
        ) {
          return format.call(this, locales, { timeZone, ...options });
        }),
      );
    }
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    for (const [name, part] of PARTS)
      spies.push(
        vi.spyOn(Date.prototype, name).mockImplementation(function (
          this: Date,
        ) {
          const read = Number(
            parts.formatToParts(this).find((one) => one.type === part)?.value,
          );
          return part === "month" ? read - 1 : read;
        }),
      );
  });
  afterAll(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });
}
